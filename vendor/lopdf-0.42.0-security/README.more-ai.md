# More AI lopdf security backport

This vendored package starts from `lopdf` 0.34.0 and backports the object
nesting limit from upstream `lopdf` 0.42.0 for RUSTSEC-2026-0187.

The app depends on this path package because Cargo could not fetch the newer
registry graph reliably in the local audit environment, and `lopdf` 0.42.0
introduces additional transitive dependencies that were not present in the
local cache. The patched package keeps the app's existing dependency graph
stable while bounding recursive array and dictionary parsing.

Backported behavior:
- `MAX_NESTING_DEPTH` caps nested arrays and dictionaries at 100 levels.
- Both `nom_parser` and optional `pom_parser` backends reject excessive object
  nesting instead of recursing until stack overflow.

Upstream fix reference: `J-F-Liu/lopdf` commit `c755394`.
