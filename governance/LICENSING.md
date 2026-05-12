---
trier_os_pack:        2026.05.06
file:                 LICENSING.md
version:              1.0.0
issued_by:            Trier OS Governance — Doug Trier
issued_at:            2026-05-06T00:00:00Z
required_for_trust:   high
optional_for_trust:   medium
---

# LICENSING — Universal Trier OS License Posture

Defines the **minimum licensing discipline** every Trier OS project follows. The goal: avoid accidental license violations, preserve attribution, and respect upstream authors.

## 1. Project license declaration

Every project **MUST** clearly declare its license:

- A `LICENSE` file at the repository root with the full license text
- A `package.json` `"license"` field (or equivalent in the language's manifest)
- A line in the README stating the license and any commercial/non-commercial constraints

Trier OS recommends MIT or Apache-2.0 for permissive projects; AGPL-3.0 for projects where derivative SaaS use must remain open; proprietary with explicit terms for closed projects.

## 2. Third-party dependency licenses

The project **MUST**:

- Maintain an automated license scan (`cargo deny`, `license-checker`, `pip-licenses`) that runs in CI as a pre-merge gate
- Maintain a `governance/LICENSE_ALLOWLIST.txt` of acceptable license SPDX identifiers
- Block introduction of dependencies whose license is not in the allowlist

Default allowlist (extend as needed):

```
MIT
Apache-2.0
BSD-2-Clause
BSD-3-Clause
ISC
MPL-2.0
0BSD
Unlicense
CC0-1.0
Zlib
```

Default blocklist (require explicit project-level approval):

```
GPL-2.0
GPL-3.0
AGPL-3.0
LGPL-2.1
LGPL-3.0
SSPL-1.0
BUSL-1.1
Proprietary
```

GPL-family in a permissively-licensed project is not automatically forbidden but **MUST** be a deliberate decision documented in the project's `LICENSE_NOTES.md`.

## 3. Attribution requirements

When the project ships a binary that includes third-party code:

- A `NOTICE` file (or equivalent — `THIRD_PARTY_LICENSES.md`, in-app About panel, etc.) **MUST** list every third-party dependency and its license
- The list **MUST** be auto-generated from the lockfile, not hand-maintained
- For Apache-2.0 dependencies, the original `NOTICE` text **MUST** be preserved verbatim

## 4. AI/ML model licensing

Models are software with their own licenses. The project **MUST**:

- Maintain a `governance/MODEL_LICENSES.json` mapping each shipped or referenced model to its license terms
- For models requiring acceptance (gated repos like Stability Community License, Llama Community License), document the user's responsibility clearly in the UI before download
- For commercial-revenue-cap licenses (e.g. Stability AI Community License $1M cap), the application **MUST NOT** mislead users about the cap by suggesting "free for any use"

The application is responsible for the licenses of code it ships. The user is responsible for the licenses of models they download. The line is drawn at: bytes the user obtained from the user's own action vs bytes shipped in the installer.

## 5. Trademark posture

- "Trier OS™" is a registered trademark (USPTO Serial No. 99733829)
- "More AI by Trier OS" is a product name protected under the same mark
- Forks and derivatives **MUST NOT** use the Trier OS™ mark without written permission
- Compatible products built using the Trier OS Governance Pack **MAY** state "Built with Trier OS Governance Pack v{version}" without permission, provided the statement is accurate

## 6. Contributor licensing

For projects that accept external contributions:

- Choose ONE of: CLA (Contributor License Agreement), DCO (Developer Certificate of Origin sign-off), or "by submitting a PR you grant us a perpetual license to use your contribution under the project's license"
- Document the choice in `CONTRIBUTING.md`
- Enforce the chosen mechanism in CI (DCO check, CLA bot, etc.)

## 7. License-violation handling

When a license violation is detected (e.g. a new dependency with a forbidden license):

1. Block the merge — pre-merge gate fails
2. Surface the offending dependency + its license in the CI output
3. Offer the contributor 3 paths: (a) replace with a compatibly-licensed alternative, (b) remove the dependency, (c) escalate to project-level approval with a documented justification

When a violation is detected post-release:

1. Issue an immediate patch removing the offending dependency
2. Document the incident in INCIDENT.md per its severity policy
3. Update the allowlist + tooling to prevent recurrence

## 8. License auditing as part of release

Pre-release gates (per GATES.md §3) include a full license scan. The output is archived alongside the release artifact for public verification. A user can ask "what licenses am I implicitly accepting by using v1.4.0 of this app" and receive a precise answer from the archived scan.

## 9. Patent posture

- The project **MUST NOT** assert patents against good-faith users of the project
- For Apache-2.0 licensed code, the patent grant in §3 of the license applies automatically
- For other licenses, the project **SHOULD** include a `PATENTS` file granting patent peace to good-faith users
