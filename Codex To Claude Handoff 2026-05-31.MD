# Codex to Claude Handoff - 2026-05-31

## Canonical Tracker

Continue from `Codex Full Audit Cleanup 2026-05-31.MD`. Update each checkbox only
when the repair is verified. The older task lists are archived.

## Verified Repairs

- IDE `role_badges` null crash fixed.
- Frontend lint debt repaired; `npm run lint`, `npm run typecheck`, and
  `npm run build` pass.
- Smoke browser suite passes: `npm run e2e:smoke` -> 4 passed.
- Remediation browser suite passes:
  `npm run e2e -- e2e/codex-remediation.spec.ts` -> 19 passed.
- Windows key storage uses DPAPI envelopes, migrates legacy AES records, and has
  an end-to-end Windows boundary test.
- Normalized execution gateway now uses provider-native IDs, fails closed on
  unknown adapters and disabled offerings/routes, propagates cancellation, and
  calculates cost from facts.
- `0305_backfill_normalized_catalog.sql` imports normalized catalog facts and was
  verified with the full numbered migration chain plus a seeded transition.
- Normalized swarm scoring is wired into live selection.
- Rust formatting passes.
- Full Rust tests passed before the final MCP boundary batch:
  `cargo test --manifest-path src-tauri/Cargo.toml` -> 155 unit tests passed,
  1 illustrative doctest intentionally ignored.
- Clippy is explicitly baselined at 465 existing warnings-as-errors in
  `governance/CLIPPY_BASELINE.md`.

## Last Staged Repair - Verify First

Codex stopped immediately after applying and formatting a filesystem boundary
repair. It has not received a post-edit `cargo check` or `cargo test`.

Files:

- `src-tauri/src/path_boundary.rs` - new shared canonical root-bound resolver
  with traversal tests.
- `src-tauri/src/lib.rs` - exports `path_boundary`.
- `src-tauri/src/commands/worker_dispatch.rs` - live read/write workers use the
  shared resolver. This closes a new-file `..` traversal weakness.
- `src-tauri/src/mcp_stdio.rs` - dormant stdio scaffold now requires
  `MORE_AI_MCP_WORKSPACE_ROOT` for read, write, and directory listing.

Important discovery: the stdio module exists at `src-tauri/src/mcp_stdio.rs`, not
`src-tauri/src/commands/mcp_stdio.rs`. It appears dormant: no module export or
`--mcp-stdio` entrypoint wiring was found. The active HTTP MCP implementation is
`src-tauri/src/commands/mcp_server.rs`; its IDE apply path currently acknowledges
and logs rather than writing files.

Run first:

```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml path_boundary
cargo test --manifest-path src-tauri/Cargo.toml
git diff --check
```

If green, mark the MCP/worker filesystem scoping tracker item complete. Decide
whether to wire the stdio scaffold intentionally or leave it dormant and
document that choice.

## Remaining Priority Work

1. Remove or strictly bound legacy completion fallback in
   `src-tauri/src/commands/model_completion.rs`.
2. Migrate remaining direct provider and key-store bypasses to the normalized
   gateway and credential resolver.
3. Extend route-aware selection beyond Catalog and swarm to Chat, IDE, browser,
   documents, and worker dispatch.
4. Continue the IDE hardening queue in the canonical tracker: resumable
   approvals, per-file confirmation enforcement, cancellation trees, budgets,
   CLI contracts, directives, compile loop, Conductor loops, and capability IDs.
5. Keep known scaffolds visibly deferred rather than checking them off.

## Working Tree Warning

The repository was already heavily dirty when the audit started. Preserve user
changes. Rust formatting was applied workspace-wide, so expect a broad mechanical
Rust diff and Windows LF-to-CRLF warnings from `git diff --check`.
