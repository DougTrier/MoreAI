# Dependency And Supply Chain Review

Last updated: June 21, 2026

This review defines the release evidence required for npm, Cargo, Python wheels, bundled runtimes, licenses, and SBOM.

## npm Layer

- Source of truth: `package.json` and lockfile.
- Release evidence: install from lockfile, audit known advisories, confirm no dependency installs occur at runtime.
- UI/runtime dependency status is separate from npm dependency health.

## Cargo Layer

- Source of truth: `src-tauri/Cargo.toml` and `Cargo.lock`.
- Release evidence: dependency/license review, no unreviewed build scripts, no release-only devtools enablement, no direct `npm run tauri build` release path.
- Security-sensitive crates: Tauri plugins, SQLite/SQLx, reqwest/TLS, Windows APIs, crypto/key storage.

## Python Wheelhouse

- Source of truth: `scripts/build-release.ps1`, Python release manifests, and bundled runtime zips.
- Release rule: installer bundles Python 3.11 runtime and required packages; production must not run `pip install` after setup.
- Allowed post-install downloads: AI model weights and approved CUDA torch replacement only.
- Release evidence: wheelhouse license review and offline install pass.

## Runtime And Model Manifests

- Source of truth: `src-tauri/resources/dependency_manifest.json`, runtime model manifests, and offline export manifest.
- Release evidence: every missing runtime has a truthful setup/repair action, and unavailable models are hidden from primary selectors.

## SBOM Expectations

Release SBOM should include:

- App/package metadata.
- npm dependencies.
- Cargo crates.
- Python packages inside `python_env.zip` and other bundled Python runtime zips.
- Bundled local runtimes and media/browser resources.
- License and source URL where available.

The SBOM artifact is a signing/release gate. This document is the review plan; it does not replace the generated SBOM.

## Signing And Installer Integrity

Release signing evidence should include:

- The exact git commit and release build command used. Release builds must use `scripts/build-release.ps1`, not direct `npm run tauri build`.
- SHA-256 hashes for the MSI/NSIS installer, bundled `python_env.zip`, and any companion runtime archives.
- Authenticode signature verification for the Windows installer and main executable.
- Timestamp authority result, certificate subject, certificate thumbprint, and certificate expiration date.
- A clean-machine install note confirming the installer runs without internet except model weights and the approved CUDA torch upgrade path.
- A post-install smoke note confirming the app starts, opens Settings health/diagnostics, and does not attempt runtime pip/npm/Cargo installs.

Unsigned local test installers may be used for development only. Enterprise release candidates must not be marked ready until signing and hash evidence are attached to the release record.
