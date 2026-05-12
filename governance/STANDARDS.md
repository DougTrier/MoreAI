---
trier_os_pack:        2026.05.06
file:                 STANDARDS.md
version:              1.0.0
issued_by:            Trier OS Governance — Doug Trier
issued_at:            2026-05-06T00:00:00Z
required_for_trust:   high
optional_for_trust:   medium
---

# STANDARDS — Universal Trier OS Code Conventions

Defines the **minimum code conventions** every Trier OS project follows. The goal is professional, deterministic, maintainable code that any contributor can read without context-switching cost.

## 1. File and directory structure

Every project root contains:

```
<project>/
├── src/                — application source
├── src-tauri/          — Tauri shell (for desktop apps)
├── tests/ or e2e/      — automated tests
├── docs/               — user-facing documentation
├── governance/         — this pack
├── migrations/         — schema migrations (numbered, immutable)
├── README.md           — project overview, install, quick-start
├── ROADMAP.md          — phases and status
├── CHANGELOG.md        — semver-tagged release history
└── package.json / Cargo.toml / etc.
```

## 2. Naming conventions

- **Files**: `snake_case.ext` for Rust/Python, `PascalCase.tsx` for React components
- **Types** (Rust struct, TS interface): `PascalCase`
- **Functions**: `snake_case` in Rust/Python, `camelCase` in TypeScript
- **Constants**: `SCREAMING_SNAKE_CASE`
- **CLI flags**: `--kebab-case`
- **Database columns**: `snake_case`
- **Tauri commands**: `snake_case` (matches the Rust function name they wrap)
- **Tauri events**: `domain:action` (e.g. `chatter:turn_started`)

## 3. Function and module size

- Soft cap on function length: **50 lines**
- Hard cap: **100 lines** — exceeding this requires refactoring or a comment explaining why a single function is the right shape (e.g. a long match expression)
- File size soft cap: **600 lines** — beyond which the file should be split into a module/directory

## 4. Comment policy

- Default: **no comments**. Names, signatures, and structure should make the WHAT obvious
- Comments are required only when the WHY is non-obvious — a hidden constraint, an unintuitive workaround, a subtle invariant
- Forbidden comment patterns:
  - `// added X` / `// fixed Y` / `// TODO: refactor` (use git history + issue tracker)
  - `// see issue #123` (rots; reference in commit body, not code)
  - Multi-paragraph docstrings on internal functions (move to a design doc)
- Encouraged comment patterns:
  - Single-line `// SAFETY:` blocks above unsafe code or non-obvious invariants
  - `// SEC-X` references to specific security rules
  - `// PERF:` for non-obvious performance trade-offs

## 5. Error handling

- Every fallible operation returns `Result<T, E>` (Rust) or throws / returns a typed error (TS/Python)
- Silent failures (`let _ = …` ignoring an error) are **forbidden in production paths**; permitted only in cleanup code where the cleanup is best-effort
- User-facing errors must:
  - Identify what went wrong in plain language
  - Suggest a recovery action where possible
  - Never leak internal stack traces unless the user explicitly enabled debug mode

## 6. Logging levels

| Level | When | Example |
|---|---|---|
| `error` | Operation failed in a way the user must know about | "Database write failed: disk full" |
| `warn`  | Recoverable degradation | "Cloud provider unreachable; using cached data" |
| `info`  | Significant state transitions | "Session started", "Migration applied" |
| `debug` | Detail useful when troubleshooting | "Routing decision: openai/gpt-4o (cost $0.003)" |
| `trace` | Verbose, off by default | Per-token streaming, request bodies |

**Never log secrets at any level.** This is a SEC-2 invariant; violations fail the audit.

## 7. Testing requirement

- Every public function gets a unit test
- Every user-facing feature gets an integration test
- Test coverage **target**: ≥ 80% line coverage on the project's primary language(s)
- Tests must run in CI on every push; merging is blocked by failing tests
- Tests **MUST NOT** require live network access; mock external services

## 8. Dependency policy

- Adding a runtime dependency requires:
  - Justification in the commit body (why this is needed; why not a smaller alternative)
  - License compatibility check (see LICENSING.md)
  - Security review (see SECURITY.md §6)
- Dev dependencies are looser but still subject to license review

## 9. Public API stability

- Semver-strict on any module exported beyond its package boundary
- Breaking changes require a major version bump and a migration note in CHANGELOG.md
- Deprecating an export requires a minimum 1-minor-version warning period

## 10. Tooling enforcement

The following tools **MUST** run in CI for the relevant language:

- **Rust**: `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`, `cargo audit`
- **TypeScript**: `tsc --noEmit`, `eslint`, the project's test runner
- **Python**: `ruff check` (or equivalent), `mypy --strict`, `pytest`

These run as Pre-merge gates per GATES.md.

## 11. Code review

- Every change of more than 50 lines requires review by at least one other contributor (or, for solo projects, a deliberate self-review pass at least 24 hours after authoring — to catch what fresh eyes see)
- Review covers correctness, security, conventions adherence, and readability
- Review comments that are subjective preferences should be marked as such (`nit:`)
