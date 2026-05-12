---
trier_os_pack:        2026.05.06
file:                 GATES.md
version:              1.0.0
issued_by:            Trier OS Governance — Doug Trier
issued_at:            2026-05-06T00:00:00Z
required_for_trust:   high
optional_for_trust:   medium
---

# GATES — Universal Trier OS CI/CD Quality Gates

Defines the **minimum gates** that block code from advancing through the pipeline. Each gate has a clear pass/fail signal; gates do not depend on subjective review.

## 1. Pre-commit gates (run on the developer machine)

These gates run on every `git commit` via a configured hook (`husky`, `pre-commit`, or equivalent). They are **fast** (under 10 seconds) and exist to catch obvious issues before push.

| Gate | Tool | Failure action |
|---|---|---|
| Format check | `cargo fmt --check`, `prettier --check`, `ruff format --check` | Block commit; suggest auto-fix |
| Secret scan | `git-secrets`, `trufflehog`, or equivalent | Block commit; surface the candidate secret |
| File-size check | Reject files > 5 MB (avoid binary blobs in git) | Block commit |
| Trailing whitespace / final newline | Built into formatter | Auto-fix |

## 2. Pre-merge gates (run in CI on every pull request)

These gates **MUST PASS** before a PR can be merged. CI configuration enforces them; admin override requires written justification.

| Gate | Tool | Pass criteria |
|---|---|---|
| **Lint** | `cargo clippy -- -D warnings`, `eslint`, `ruff check` | Zero warnings of severity `warn` or higher |
| **Type check** | `cargo check` (compile clean), `tsc --noEmit`, `mypy --strict` | Zero errors |
| **Unit tests** | `cargo test`, `npm test`, `pytest` | All green |
| **Build** | Production-mode build for each platform target | Builds successfully |
| **Security audit** | `cargo audit`, `npm audit`, `pip-audit` | Zero CVEs ≥ CVSS 7.0; CVEs 4.0–6.9 require waiver in PR |
| **License audit** | `cargo deny check licenses`, `license-checker` | All deps in allowlist (see LICENSING.md) |
| **Coverage** | Language-appropriate coverage tool | ≥ 80% line coverage, no decrease from main |
| **Format** | Same tools as pre-commit | Clean |
| **Migration check** | sqlx checksum verification or equivalent | All applied migrations have stable hashes |

## 3. Pre-release gates (run before tagging a release)

In addition to all pre-merge gates:

| Gate | Description |
|---|---|
| **Integration tests** | Full Playwright / Selenium / equivalent end-to-end suite passes |
| **Manual smoke test** | Documented checklist completed by a human (1–2 hours), signed off in CHANGELOG |
| **Governance verify** | `verify_governance` command returns trust posture = `high` |
| **Performance baseline** | Startup time, memory, response latency within defined budgets |
| **Bundle size** | Installer/distribution size within defined budget |
| **Cross-platform** | All supported OS+arch combinations build and pass smoke tests |
| **Changelog updated** | New version entry with summary, additions, fixes, breaking changes |
| **Release notes** | User-facing notes drafted (separate from changelog) |
| **Rollback plan** | Documented procedure to revert if release is bad |

## 4. Performance budgets

Each project declares its own budgets in a `governance/performance_budgets.json` file. Defaults if unspecified:

- Cold-start time ≤ 3 seconds (interactive, not just window-on-screen)
- Memory at idle ≤ 250 MB resident
- 95th-percentile UI response latency ≤ 100 ms for non-network operations
- Bundle size (installer) ≤ 200 MB excluding bundled ML models

Regressions beyond budget block the release.

## 5. Coverage policy

- Coverage tracked per file, not just project-wide
- New files require ≥ 80% coverage from day one
- Existing files: coverage cannot DECREASE as a result of a PR (PR must add tests proportional to new code)
- Files explicitly exempted (configured in `governance/coverage_exempt.txt`): UI scaffolding, generated code, build scripts

## 6. Documentation gates

- Every public API change requires a docstring update
- Breaking changes require a CHANGELOG.md entry
- New user-facing features require an entry in user documentation (manual, README, or equivalent) before merge

## 7. Gate bypass

In rare cases a gate must be bypassed (e.g. shipping a hotfix during an outage):

- Requires written justification in the PR / commit body
- Must be reverted within 24 hours OR replaced with a permanent fix
- Bypass events are logged to `governance_audit` for postmortem

## 8. Gate evolution

These gates are the floor. Projects may add stricter gates (additional linters, stricter coverage thresholds, etc.) but **MUST NOT** weaken the floor. Weakening requires a governance pack version bump and explicit acknowledgement in the project's `governance/PACK_VERSION_NOTES.md`.

## 9. Examples (project-specific implementation)

For Rust + TypeScript projects (e.g. Tauri apps), a typical gate config:

```yaml
# .github/workflows/ci.yml — pre-merge
- run: cargo fmt --check
- run: cargo clippy -- -D warnings
- run: cargo check
- run: cargo test
- run: cargo audit
- run: npx tsc --noEmit
- run: npx eslint .
- run: npx vitest run        # or jest, etc.
- run: npx playwright test   # smoke subset
```

For pre-release, add:

```yaml
- run: npx playwright test --project=full
- run: npm run build
- run: cargo build --release
- run: npm run governance:verify
```
