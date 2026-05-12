---
trier_os_pack:        2026.05.06
file:                 INCIDENT.md
version:              1.0.0
issued_by:            Trier OS Governance — Doug Trier
issued_at:            2026-05-06T00:00:00Z
required_for_trust:   high
optional_for_trust:   medium
---

# INCIDENT — Universal Trier OS Incident Response

When something breaks — silently, loudly, or somewhere in between — this document defines what to do. Following the playbook is more important than following it perfectly.

## 1. Severity levels

| Severity | Definition | Examples | Response time |
|---|---|---|---|
| **SEV1** | Active data loss, security breach, complete unavailability | Vault corruption losing keys; arbitrary code execution; app fails to start for all users | < 60 minutes |
| **SEV2** | Major feature broken; user data not at immediate risk | Streaming hangs on every model; database read errors recoverable by restart | < 4 hours |
| **SEV3** | Single-feature degraded or rare failures | One provider's API returning 500s; non-critical UI glitch | < 24 hours |
| **SEV4** | Cosmetic or low-impact | Translated string truncated; minor visual artifact | Next release |

## 2. First response (the first 60 seconds)

For SEV1/SEV2, regardless of severity:

1. **Acknowledge** — communicate to the user that something is wrong and you are aware. Silence is the worst response.
2. **Contain** — stop the bleeding. If a feature is causing data loss, disable it. Crash > corrupt is the rule: prefer a hard fail to a silent bad state.
3. **Snapshot** — preserve evidence. Don't restart, redeploy, or wipe before capturing logs, DB state, and any error context. The 30 seconds it takes to copy a SQLite file is cheaper than days of forensic guesswork later.

## 3. Containment

Common containment actions:

- **Database corruption**: stop all writes; switch to read-only mode; copy the file to a safe location before any recovery attempt
- **Security incident**: isolate the affected device or component from the network; rotate credentials; do NOT delete logs (you need them)
- **Build broken**: revert to the last known-good release on the user's distribution channel; communicate the rollback in release notes
- **Model corruption**: switch to fallback model; surface the issue to the user; allow them to keep working

## 4. Communication — transparency is the default

- Users **MUST** be told that an incident occurred, in plain language, with what's known so far
- For SEV1/SEV2, communication happens immediately even if the cause is unknown ("we're investigating; we'll update in 30 minutes")
- Communication channels: in-app banner for active incidents; release notes for retrospective; status page if maintained
- Communication **MUST NOT** include speculation about cause; only verified facts plus "investigating"

## 5. Postmortem

For every SEV1 and SEV2:

- A blameless postmortem is written within 7 days
- The postmortem covers:
  - **Summary** — what happened, in 2–3 sentences
  - **Timeline** — UTC timestamps from first symptom to resolution
  - **Impact** — how many users, what they experienced
  - **Root cause** — the specific technical failure (not "human error")
  - **Why the safety nets didn't catch it** — the real lesson
  - **Action items** — specific, owned, dated changes that prevent recurrence
- The postmortem is published (sanitized of PII) to the project's incident log

## 6. Action items

- Every postmortem produces action items
- Each action item has: an owner, a due date, an acceptance criterion
- Action items are tracked in the project's normal task system, not in a separate "postmortem todo" graveyard
- The next time a related incident occurs, the postmortem reviews whether the previous action items would have prevented it; if not, why not

## 7. Recovery checklist

After containing and resolving:

- [ ] User-facing communication updated to "resolved"
- [ ] Logs preserved and indexed for the postmortem
- [ ] All affected backups verified or restored
- [ ] Regression test added that would have caught the original failure
- [ ] Pre-merge gates updated if a new class of error was discovered
- [ ] Postmortem drafted (within 7 days for SEV1/2)
- [ ] Action items filed in task tracker

## 8. Common runbooks

### 8.1 Database corrupted

1. Stop the application
2. Copy `<app_data>/<db_name>.db` to `<app_data>/<db_name>.db.broken_<timestamp>` (preserve evidence)
3. If the application has automated daily backups: restore from the most recent good backup
4. If no backup exists: use SQLite recovery tools (`.recover` command) on the broken file to extract what's possible
5. Restart the application; verify it starts and core functionality works
6. Surface what was lost to the user (which date range)
7. File a postmortem covering why the backup wasn't recent enough

### 8.2 Key vault unavailable

1. Detect on application start (key retrieval returns a "vault locked" error)
2. Surface to the user with clear messaging: "Your OS keychain is locked or unavailable. Local features will work; cloud features are disabled until you unlock the keychain."
3. Provide a "retry" button rather than auto-retrying (avoid prompting the user repeatedly)
4. Log the failure to the audit trail
5. Continue with full local functionality

### 8.3 Model API outage

1. Detect via repeated failed calls (5+ in 60 seconds with same error)
2. Mark the provider as `degraded` in the catalog refresh state
3. Surface a banner in the UI: "OpenAI is currently unavailable. Falling back to local models for affected requests."
4. Fall back automatically per the routing policy (if Agent Builder is in play)
5. Resume normal routing once the provider is reachable for 60+ seconds with successful calls

### 8.4 Build broken in production

1. Verify the issue is not user-environment-specific (test in a clean environment)
2. Roll back the affected distribution channel to the last known-good version
3. Communicate the rollback in release notes ("Rolled back v1.4.0 due to startup crash; investigating")
4. Identify the specific commit that introduced the issue (`git bisect` or release diff)
5. Fix and ship a patch release; do NOT re-release the broken version

### 8.5 Security disclosure received

1. Acknowledge receipt within 24 hours
2. Do not commit any related code change to a public repository before the fix is ready (use a private branch)
3. Verify the vulnerability and assess severity
4. Develop and test a fix
5. Coordinate disclosure timing with the reporter (default: 90 days from receipt)
6. Ship the fix; release notes mention the security fix without disclosing exploitation details until the disclosure window closes
7. After disclosure window, publish full details + credit the reporter

## 9. The blameless principle

Postmortems and incident reviews focus on **systems**, not people. Phrases like "X should have known better" or "Y forgot to test" are forbidden. Replace with:

- "The CI gate did not catch this because it only ran on PRs against main" (system)
- "The migration was applied without a checksum verification step" (system)
- "The user-facing error message implied the database was corrupted when it was not" (system)

Humans operating systems make mistakes. Good systems make mistakes hard to make and easy to catch.
