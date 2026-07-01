# More AI Release Build Process

Status: current release packaging runbook

Owner: Doug Trier / Trier OS

Last updated: 2026-06-29

Applies to: More AI by Trier OS v1.33.0 Windows Application NSIS builds, Supplemental optional runtime builds, diagnostic FullOffline MSI builds, and prior v1.0.9 Windows NSIS EXE security rebuilds

## Release Goal

The official More AI release build is not just a Tauri executable. The installer must carry the application shell plus the required local runtimes, manifests, and setup metadata that make visible features usable or honestly repairable on a normal Windows machine.

For that reason, the release build uses:

```powershell
.\scripts\build-release.ps1
```

Do not use plain `npm run tauri build` as the official release packaging command. It can build the app shell, but it does not by itself guarantee that the heavy runtime resources are injected into the installer.

## Why The Build Works This Way

The application has grown beyond a small desktop wrapper. A truthful release needs to include local Python services, DugBee/COE support files, model/runtime manifests, browser automation support when available, BitNet engine support when available, and a dedicated music runtime for ACE-Step.

The release script exists so development stays fast while release packaging stays complete:

- `tauri.conf.json` stays lightweight for normal development.
- Heavy release-only resources are injected at build time through a temporary Tauri config.
- Runtime zips are verified and placed in `src-tauri\resources` only for release packaging.
- Optional large or third-party pieces can be included when present without breaking the build when they are managed by first-run setup instead.

This keeps dev startup from depending on multi-hundred-megabyte archives while still producing a real installer.

## Bundled Runtime Layout

Current release packaging expects these required resources:

| Resource | Purpose |
|---|---|
| `src-tauri\resources\python_env.zip` | Shared embedded Python 3.11 runtime for built-in local sidecars and services. |
| `src-tauri\resources\python_music_env.zip` | Isolated ACE-Step music-generation runtime. |
| `src-tauri\resources\model_registry.json` | Bundled model registry fallback. |
| `src-tauri\resources\model_manifest.fallback.json` | Offline-safe model manifest fallback. |
| `src-tauri\resources\dependency_manifest.json` | Runtime dependency status and repair metadata. |
| `src-tauri\resources\bee_templates.json` | DugBee/bee prompt and behavior templates. |
| `src-tauri\resources\shell_skills.json` | Shell skill registry for built-in actions. |

Optional resources are bundled when present:

| Resource | Behavior |
|---|---|
| `src-tauri\resources\bitnet_engine` | Source folder for the bundled llama.cpp/BitNet server engine. Application builds stage the non-CUDA runtime. Supplemental builds package the large NVIDIA CUDA DLLs separately. Diagnostic FullOffline builds stage the complete folder and package it as `bitnet_engine.zip`. |
| `src-tauri\resources\playwright_browsers.zip` | Optional offline browser automation support for AI WebView/browser agent workflows. Application builds skip this by default. Supplemental builds install it into the app-data browser runtime folder. Diagnostic FullOffline builds include it automatically. |
| `src-tauri\resources\MicrosoftEdgeWebView2RuntimeInstallerX64.exe` | Optional explicit WebView2 installer resource. |
| `src-tauri\resources\MicrosoftEdgeWebview2Setup.exe` | Optional explicit WebView2 setup resource. |
| `src-tauri\resources\ffmpeg.exe` or `src-tauri\resources\ffmpeg` | Optional standalone FFmpeg binary. |

If optional resources are missing, the build may still succeed, but the app must report the dependency truthfully and provide a guided setup or fallback path.

## ACE-Step Music Runtime

ACE-Step is not an Ollama model and is not a Hugging Face chat model. It is a Python music-generation runtime used by More AI's music features. It belongs in the installer as a runtime dependency, while its very large model weights remain managed separately unless an explicit offline pack is requested.

ACE-Step is packaged separately as `python_music_env.zip` for four reasons:

- It has its own dependency shape, including the ACE-Step package and music/audio generation libraries.
- It pins music-specific versions such as the transformer stack used by ACE-Step, which should not destabilize the shared Python sidecar runtime.
- It lets the app extract and repair the music runtime independently into the app data folder as `python_music_embed`.
- It keeps future updates smaller and clearer: music runtime changes do not force unrelated sidecar runtime churn.

In release builds, Music Studio should use `python_music_env.zip`. Debug builds may fall back to the developer's preferred Python only when the bundled music runtime is missing.

## What Is Not Bundled By Default

The base installer does not bundle every large AI model weight. That is intentional.
Ollama is packaged as a managed external runtime, not as a bundled More AI engine. More AI can discover and guide Ollama setup, while llama.cpp / BitNet when `src-tauri\resources\bitnet_engine\llama-server.exe` is available is treated as the bundled local runtime path. If CUDA llama.cpp DLLs are installed beside that engine, NVIDIA systems can use GPU offload. The Application NSIS profile keeps the CUDA payload out of the EXE; the Supplemental EXE installs NVIDIA CUDA DLLs into `%USERPROFILE%\.more_ai\bitnet_engine`.

Not bundled by default:

- Large chat model weights.
- Large image, video, voice, and music model weights.
- GPU drivers, CUDA, ROCm, DirectML, or vendor-specific acceleration stacks.
- User API keys and paid provider credentials.
- Optional fully offline model packs unless the user explicitly exports one.

The default installer should be application-size focused but runtime-ready. On first run, More AI scans for existing models, imports what is already usable, and offers guided downloads for missing model weights.

## Full Build Flow

Use this path when rebuilding everything from reviewed dependency inputs:

```powershell
Set-Location "G:\More AI by Trier OS"

.\scripts\python-release\resolve-wheelhouse.ps1 -Environment embedded
.\scripts\python-release\resolve-wheelhouse.ps1 -Environment music

.\scripts\build-release.ps1
```

The wheelhouse resolve step writes reviewed manifests under:

```text
scripts\python-release\manifests\embedded.wheelhouse.json
scripts\python-release\manifests\music.wheelhouse.json
```

The build script verifies those manifests before installing packages into the embedded runtimes. If the manifest is missing, the script stops instead of silently building an unreviewed runtime.

## Faster Rebuild Flow

When `python_env.zip`, `python_music_env.zip`, and other release resources already exist and only the app shell needs to be rebuilt, use:

```powershell
Set-Location "G:\More AI by Trier OS"

.\scripts\build-release.ps1 -UseExistingRuntimeZips
```

This mode still requires both runtime zips and still injects the release resources into Tauri. It is faster because it does not reinstall the Python wheelhouses.

## Package Profiles

The release script supports three shipping profiles plus one diagnostic profile.

### Application Profile

Application is the default shipping profile. `Standard` remains accepted as a backwards-compatible alias:

```powershell
.\scripts\build-release.ps1 -UseExistingRuntimeZips
```

Application produces the normal NSIS installer. It includes the app shell, Python runtimes, music runtime, FFmpeg when present, the Tauri embedded WebView2 bootstrapper, governance/resources, and the default non-CUDA BitNet/llama.cpp runtime. It intentionally skips Playwright browsers and oversized NVIDIA CUDA BitNet DLLs.

The release script also creates a clear alias beside Tauri's default installer output:

```text
src-tauri\target\release\bundle\nsis\More AI Application_<version>_x64-setup.exe
```

This is the primary app installer users should download first.

### Supplemental Profile

Supplemental is the optional heavyweight local runtime package:

```powershell
.\scripts\build-release.ps1 -PackageProfile Supplemental
```

Supplemental produces:

```text
src-tauri\target\release\bundle\supplemental\More AI Supplemental_<version>_x64-setup.exe
```

It installs:

- NVIDIA CUDA BitNet/llama.cpp DLLs into `%USERPROFILE%\.more_ai\bitnet_engine`
- Playwright browser automation runtime into `%APPDATA%\com.trieross.more-ai\playwright_browsers`

Install order:

1. Install **More AI Application**.
2. Install **More AI Supplemental** only if the user wants NVIDIA llama.cpp/BitNet GPU acceleration or offline Playwright browser automation.

The app can still run without Supplemental. Users can add it later without reinstalling the application.

### FullOffline Profile

FullOffline is diagnostic only after v1.10 external-machine testing showed the ~2.3 GB embedded-CAB MSI can fail with Windows Installer errors such as "The system cannot open the device or file specified."

```powershell
.\scripts\build-release.ps1 -UseExistingRuntimeZips -PackageProfile FullOffline
```

FullOffline defaults to the MSI bundle target and includes:

- `python_env.zip`
- `python_music_env.zip`
- `playwright_browsers.zip`
- Full BitNet/llama.cpp runtime compressed as `bitnet_engine.zip`, including NVIDIA CUDA payload files when they are present in `src-tauri\resources\bitnet_engine`
- FFmpeg when present
- Tauri embedded WebView2 bootstrapper
- Governance, model registry, dependency manifest, DugBee, and shell skill resources

FullOffline still does not bundle large AI model weights. Models such as Granite 4.1 8B remain guided downloads or user-imported assets after install.

The FullOffline MSI is built as one installer with multiple embedded CAB streams. Tauri still generates the WiX source, but `build-release.ps1` rewrites the generated WiX media layout so the BitNet/CUDA zip, Python runtime, music runtime, and browser automation payloads live in separate embedded CABs. This avoids the single-CAB payload limit, but it did not pass external install validation for v1.10.

Do not force FullOffline to NSIS. NSIS and single-CAB MSI packaging both fail on the complete offline payload. Use the default command above so the split-CAB MSI path runs.

Do not publish FullOffline as the primary user download unless it has passed fresh external-machine install validation. The current v1.33.0 public/private tester path is **More AI Application + optional More AI Supplemental**.

## Installer Output Locations

After a successful release build, installers are written under the Tauri release bundle folder:

```text
G:\More AI by Trier OS\src-tauri\target\release\bundle
```

Current v1.33.0 installer locations:

```text
G:\More AI by Trier OS\src-tauri\target\release\bundle\nsis\More AI by Trier OS_1.33.0_x64-setup.exe
G:\More AI by Trier OS\src-tauri\target\release\bundle\nsis\More AI Application_1.33.0_x64-setup.exe
G:\More AI by Trier OS\src-tauri\target\release\bundle\supplemental\More AI Supplemental_1.33.0_x64-setup.exe
```

FullOffline MSI candidate location:

```text
G:\More AI by Trier OS\src-tauri\target\release\bundle\msi\More AI by Trier OS_1.33.0_x64_en-US.msi
```

Future versioned builds should follow the same pattern:

```text
src-tauri\target\release\bundle\nsis\More AI by Trier OS_<version>_x64-setup.exe
src-tauri\target\release\bundle\nsis\More AI Application_<version>_x64-setup.exe
src-tauri\target\release\bundle\supplemental\More AI Supplemental_<version>_x64-setup.exe
src-tauri\target\release\bundle\msi\More AI by Trier OS_<version>_x64_en-US.msi
```

Application NSIS remains the primary public/private tester download. Supplemental is the optional local acceleration/browser automation package. FullOffline MSI is diagnostic-only until it passes external install validation.

## Installer Branding Requirement

The release installers must look like More AI products, not generic Windows packages.

Required installer branding assets:

| Purpose | Required Asset |
|---|---|
| App, EXE, MSI, taskbar, and Explorer icon | `src-tauri\icons\icon.ico` plus the generated PNG/icon set in `src-tauri\icons` |
| NSIS installer header | `src-tauri\installer-assets\nsis_header.bmp` |
| NSIS installer sidebar | `src-tauri\installer-assets\nsis_sidebar.bmp` |
| MSI/Wix banner | `src-tauri\installer-assets\wix_banner.bmp` |
| MSI/Wix dialog image | `src-tauri\installer-assets\wix_dialog.bmp` |

Before shipping a release:

- The `.exe` installer file must show the More AI icon in Windows Explorer.
- The `.msi` installer must use More AI branding where Windows Installer allows it.
- Opening the `.exe` installer must show More AI by Trier OS branding and More AI logo artwork, not the default Tauri, NSIS, or Windows placeholder visuals.
- Installer visuals must be checked at 100%, 125%, and 150% Windows scaling.
- If the More AI logo changes, regenerate `src-tauri\icons\icon.ico`, the PNG icon set, and the installer BMP artwork before building the release.
- The branding files must be checked as part of release verification before hashes are recorded.

## Music Runtime Only

When only ACE-Step/music dependencies changed:

```powershell
Set-Location "G:\More AI by Trier OS"

.\scripts\python-release\resolve-wheelhouse.ps1 -Environment music
.\scripts\build-release.ps1 -MusicOnly
```

This produces or refreshes:

```text
src-tauri\resources\python_music_env.zip
scripts\python-release\manifests\music.installed.json
```

After that, run the full release build or the faster `-UseExistingRuntimeZips` build to produce the NSIS EXE installer.

## Verification Commands

Minimum release verification used for the current package:

```powershell
npm run typecheck
npm run test:db-health
npm run test:migrations
npm run test:runtime-dependencies
npm run test:coe-music
npm run test:db-installed-startup

Set-Location "G:\More AI by Trier OS\src-tauri"
cargo check

Set-Location "G:\More AI by Trier OS"
.\scripts\build-release.ps1 -UseExistingRuntimeZips
```

FullOffline candidate verification should use:

```powershell
Set-Location "G:\More AI by Trier OS"
.\scripts\build-release.ps1 -UseExistingRuntimeZips -PackageProfile FullOffline
```

Additional release candidates should also run the broader app gates when time allows:

```powershell
npm run lint
npm run build
npm run e2e
npm run test:clean-machine-acceptance
```

Database health is a release blocker. Do not package or publish an installer if DB health, migration immutability, startup readiness, or key-store degraded-state checks fail.

No mock or fake release paths. Compiled EXE/MSI builds must call real Tauri commands and real backend paths; E2E mock bridges, test-only globals, and placeholder release behavior are blockers.

Installed voice acceptance must prove the packaged Bee TTS path, not a source checkout fallback. Confirm `src-tauri\resources\bee_server.py` is bundled, voice assets write under `%USERPROFILE%\.more_ai\bee`, and `frontend-startup-ready.json` reports packaged-app readiness with TTS ready. `script_source: source_checkout` is a failure for installed acceptance. Web Speech fallback is not a release-ready voice pass.

Before running high-risk smoke commands, review `AV_SAFE_VERIFICATION_RUNBOOK.md`. The command-safety problem to avoid is malformed or insufficiently checked Codex-launched command lines. Do not count any antivirus-blocked, interrupted, quarantined, or malformed-command run as passing evidence. When automated smoke is unsafe, use `DUGBEE_TTS_LIVE_ACCEPTANCE_CHECKLIST.md` for manual DugBee/TTS acceptance evidence.

## Current v1.33.0 Local IDE Rebuild Target

The v1.33.0 installer is the current target for the local-runtime and IDE-routing rebuild. It should be built with:

```powershell
.\scripts\build-release.ps1 -UseExistingRuntimeZips
```

For the full self-contained installer candidate, use:

```powershell
.\scripts\build-release.ps1 -UseExistingRuntimeZips -PackageProfile Application
.\scripts\build-release.ps1 -PackageProfile Supplemental
```

The Application NSIS EXE is the primary upload path. The Supplemental EXE is a custom self-extracting package that installs the heavyweight optional local runtimes: Playwright browser assets and CUDA-capable BitNet/llama.cpp DLLs. The diagnostic FullOffline MSI remains useful for packaging research, but it is not the v1.33.0 download path until it passes fresh external-machine install validation. Large model weights remain guided downloads or imports.

## Previous v1.0.9 Security Rebuild Artifact

Built on 2026-06-28 using `.\scripts\build-release.ps1 -UseExistingRuntimeZips` after the vendored `lopdf` nesting guard security remediation. Only the NSIS EXE is intended for GitHub release upload for this rebuild.

| Artifact | Size | SHA-256 |
|---|---:|---|
| `src-tauri\target\release\bundle\nsis\More AI by Trier OS_1.0.9_x64-setup.exe` | 1532.10 MB | `19F92114BD47C8408AD725F040F08AAE618DDDE37C87EFE1B9830B489B192880` |

## Previous v1.0.8 Release Artifacts

Built on 2026-06-10 using `.\scripts\build-release.ps1 -UseExistingRuntimeZips` after rebuilding the ACE-Step music runtime and applying the installed-machine hardening pass for Ollama readiness, FFmpeg download recovery, and hidden Windows child processes.

| Artifact | Size | SHA-256 |
|---|---:|---|
| `src-tauri\target\release\bundle\msi\More AI by Trier OS_1.0.8_x64_en-US.msi` | 1525.89 MB | `B875B0B81B1D775674F4ADC48120257769C646C7C632336101C689CDEFBE77FB` |
| `src-tauri\target\release\bundle\nsis\More AI by Trier OS_1.0.8_x64-setup.exe` | 1504.90 MB | `7B480EAAEC8FCC7B0C664BE69D74A5ABD726E89382B569EFD7BED2DEBB5A312C` |
| `src-tauri\resources\python_music_env.zip` | 570.05 MB | `0238AD8021A7472F895844468AEF106DC4330D60494D592D415BB1128C5DB6DD` |

The music runtime zip was inspected and contains ACE-Step package files, including:

```text
Lib\site-packages\acestep\pipeline_ace_step.py
```

## Known Non-Fatal Build Warnings

The current release build may report non-fatal Vite warnings for large deferred chunks and mixed static/dynamic imports. These are expected for now because heavy workspaces are code-split but still large.

The Rust release build may also report unused-code warnings in areas that are active in debug or adjacent runtime paths. These should be cleaned up over time, but they did not block the v1.0.8 installer build.

## Release Rule Of Thumb

If a feature is visible, the installer must either include the runtime needed to use it or the app must clearly show a guided setup path. Do not call a package release-ready just because the Tauri shell builds.
