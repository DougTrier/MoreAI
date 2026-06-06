# Embedded Python Release Manifests

The release installer must not resolve Python packages from moving indexes while
it is being assembled. Use the reviewed wheelhouse workflow:

1. Run `scripts/python-release/resolve-wheelhouse.ps1 -Environment embedded`.
2. Review and commit `manifests/embedded.wheelhouse.json`.
3. Run `scripts/build-release.ps1 -CleanPythonCache -PythonOnly`.

`resolve-wheelhouse.ps1` is the only networked package-resolution step. It
downloads a clean wheelhouse from the exact direct pins in
`requirements/<environment>.txt` and writes a SHA-256 manifest for every
artifact. `build-release.ps1` verifies that manifest, installs only from the
local wheelhouse, runs `pip check`, generates an installed-package manifest,
and creates `src-tauri/resources/python_env.zip`.

The shared embedded environment intentionally excludes mutually incompatible
workloads. See `workload-matrix.json` before enabling a Python-backed feature.

