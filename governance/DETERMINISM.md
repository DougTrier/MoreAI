---
trier_os_pack:        2026.05.06
file:                 DETERMINISM.md
version:              1.0.0
issued_by:            Trier OS Governance — Doug Trier
issued_at:            2026-05-06T00:00:00Z
required_for_trust:   high
optional_for_trust:   medium
---

# DETERMINISM — Universal Trier OS Reproducibility Rules

Software with non-deterministic behavior is software you cannot debug, audit, or trust. This document defines the **minimum determinism guarantees** every Trier OS project ships.

## 1. Pinned dependencies

- Every dependency in every package manager **MUST** be pinned to an exact version in the lockfile
- Lockfiles (`Cargo.lock`, `package-lock.json`, `pnpm-lock.yaml`, `requirements.txt` with hashes, `Pipfile.lock`, etc.) **MUST** be committed to version control
- Version ranges (`^1.0`, `~2.5`, `>=1.0`) are forbidden in lockfiles
- Floating tags in container base images (`latest`, `stable`) are forbidden; use SHA digests

## 2. Reproducible builds

- Same source + same toolchain + same lockfile → same binary hash
- Build artifacts in CI must produce a SHA-256 digest that matches local builds against the same git commit
- Where deterministic builds are impossible (timestamp embedding in some Rust codegen, etc.), the source of non-determinism MUST be documented in the build pipeline

## 3. No randomness in production decision paths

Anything that affects user-visible behavior MUST be deterministic given inputs. Exceptions:

- Cryptographic key generation, nonce generation, and similar **security-required** randomness
- UI-only effects (background animation jitter, etc.) — randomness must not propagate into stored state

When randomness is required, document it explicitly in the code with a `// PERF:` or `// CRYPTO:` comment.

## 4. Time handling

- Reading the current time at decision points (e.g. inside a routing function) is acceptable but **MUST** be recorded alongside the decision so it can be replayed
- Treat time as input: functions that depend on time should accept it as a parameter rather than calling `Date.now()` / `Utc::now()` internally — except at the system boundary
- Tests **MUST NOT** depend on real wall-clock time; use injected clocks or fixed offsets

## 5. Migrations are immutable

- Once a migration file (`NNNN_name.sql`) is committed and applied to any environment, it is **frozen forever**
- Even comment changes to an applied migration trigger checksum failures and crash app startup (this is intentional)
- Schema corrections require a new migration file with a higher number, never editing the original
- This rule has saved more production databases than any other rule in this pack

## 6. Order-independent operations

- Set operations are preferred over list operations when order doesn't carry meaning
- Database queries with multi-row results that don't have an explicit `ORDER BY` clause are forbidden in production paths — SQLite's row order is not stable across versions
- Hash maps that are iterated for output **MUST** be sorted before iteration unless order genuinely doesn't matter

## 7. Environment isolation

- Production behavior **MUST NOT** depend on developer machine state:
  - No reading from `~/` paths in production code (except OS-blessed app data dirs)
  - No reading from environment variables that aren't documented in the README
  - No silent fallbacks to localhost services
- The application must run identically in:
  - A fresh user account on the same OS
  - A CI runner with no developer tools installed
  - A container with only the documented runtime dependencies

## 8. Floating-point caveats

- Cross-platform float semantics are not bit-identical for every operation
- For values that must round-trip exactly (financial amounts, audit hashes), use integer or fixed-point representations
- For pricing data: store as decimal strings (`"0.0025"`), parse at use-site, never serialize floating-point dollar amounts

## 9. Caching invariants

- Every cache **MUST** have:
  - An explicit invalidation rule (TTL, event-driven, or version-stamped)
  - A documented purge mechanism the user can invoke
  - A path the application can take with the cache empty (no behavior should require warm cache)
- Cache keys **MUST** include a version stamp so a code change that changes the meaning of the cached value invalidates old entries automatically

## 10. Acceptable non-determinism

The following are inherently non-deterministic and exempt from §3:

- Network round-trip latency (record it, don't fight it)
- Output of non-zero-temperature LLM calls (record the seed if the API supports one)
- Concurrent task scheduling outcomes (use explicit ordering primitives where outcome matters)
- File-system mtime updates (don't depend on them for application logic)

## 11. Validation

A `governance/verify_determinism` test (per project) **MUST** run in CI to confirm:

- All lockfiles present and valid
- No `Date.now()` / `Utc::now()` calls in pure decision functions (linting check)
- Migration checksums match (sqlx native)
- Build artifact hash matches the previous CI run for the same commit
