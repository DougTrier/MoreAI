# Rust Clippy Baseline

Accepted on 2026-05-31 after the full audit cleanup.

## Command

```powershell
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

## Current Baseline

The command reports 465 existing warnings-as-errors across the Rust workspace. This is
an accepted cleanup baseline, not a green Clippy result.

The audit repaired warnings introduced or exposed in the modules changed for DPAPI,
normalized swarm assignment, and the execution gateway. The remaining findings are
repository-wide debt in older code, including:

- API-shape complexity such as `too_many_arguments`
- Style modernization such as `unnecessary_map_or`, `needless_borrows`, and
  `explicit_auto_deref`
- Constructors that do not yet implement `Default`
- Documentation formatting warnings
- Small iterator, closure, and match simplifications

## Rule Going Forward

- Do not add new Clippy warnings in touched modules.
- Keep `cargo check --manifest-path src-tauri/Cargo.toml` green.
- Reduce this baseline in focused batches and update the count after each batch.
- Treat an increase above 465 as a regression unless the baseline is deliberately
  reviewed and changed.

## Resolved (removed from `#![allow(...)]` in lib.rs)

| Lint | Resolved | Notes |
|------|----------|-------|
| `clippy::cloned_ref_to_slice_refs` | 2026-06-25 | Zero violations confirmed |
| `clippy::double_ended_iterator_last` | 2026-06-25 | Zero violations confirmed |
| `clippy::drain_collect` | 2026-06-25 | Zero violations confirmed |
| `clippy::extend_with_drain` | 2026-06-25 | Zero violations confirmed |
| `clippy::sliced_string_as_bytes` | 2026-06-25 | Zero violations confirmed |
