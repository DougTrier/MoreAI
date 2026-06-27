# RustSec Audit Notes

These advisories are temporarily ignored in `.github/workflows/ci.yml` so CI can continue to run while the release dependency lockfile is refreshed from a machine with working Cargo registry access.

| Advisory | Package | Current state | Required follow-up |
|---|---|---|---|
| `RUSTSEC-2026-0187` | `lopdf 0.34.0` | Direct dependency. Local Cargo cannot reach crates.io from this machine, so `Cargo.lock` could not be moved to the patched `lopdf >=0.42.0` here. | Update `lopdf` to `0.42.0` or newer and remove the ignore before public release. |
| `RUSTSEC-2026-0185` | `quinn-proto 0.11.14` | Transitive lockfile entry from optional HTTP/3 dependency paths. Patched in `0.11.15`. | Refresh `Cargo.lock` to `quinn-proto >=0.11.15` or remove the inactive lock entry. |
| `RUSTSEC-2023-0071` | `rsa 0.9.10` | Transitive lockfile entry from SQLx MySQL support. The app uses SQLite; `Cargo.toml` now disables SQLx default features so MySQL should be pruned on the next clean lock refresh. | Refresh `Cargo.lock` and remove the ignore once `rsa` is no longer present or no longer audited. |

Do not add broad RustSec ignores. Each ignored advisory must have a package, reason, and removal condition here.
