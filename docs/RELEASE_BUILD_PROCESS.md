# More AI Release Build Process

Status: current release packaging runbook

Owner: Doug Trier / Trier OS

Last updated: 2026-06-15

Applies to: More AI by Trier OS v1.0.8 Windows MSI and NSIS EXE builds

## Current Installer Recommendation

NSIS EXE is the recommended installer for the current release path.

The MSI is still built for diagnosis and future validation, but it is release-blocked as an equal public installer until both defects reported from external-machine installs are fixed and revalidated:

- Wix/MSI install screens showed default text bleeding through or overlapping the branded artwork.
- MSI install completed but launch-from-installer did not reliably start the app, while the NSIS EXE install and Start Menu launch worked.

Do not present MSI as equal to the NSIS EXE in release notes until the MSI passes the visual and launch validation gates below.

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
| `src-tauri\resources\bee_server.py` | Bee TTS sidecar script loaded as a packaged resource in release builds. |
| `src-tauri\resources\shell_skills.json` | Shell skill registry for built-in actions. |

Optional resources are bundled when present:

| Resource | Behavior |
|---|---|
| `src-tauri\resources\bitnet_engine` | Bundled llama.cpp/BitNet server engine when the script can resolve a Windows binary. |
| `src-tauri\resources\playwright_browsers.zip` | Offline browser automation support for AI WebView/browser agent workflows. |
| `src-tauri\resources\MicrosoftEdgeWebView2RuntimeInstallerX64.exe` | Optional explicit WebView2 installer resource. |
| `src-tauri\resources\MicrosoftEdgeWebview2Setup.exe` | Optional explicit WebView2 setup resource. |
| `src-tauri\resources\ffmpeg.exe` or `src-tauri\resources\ffmpeg` | Optional standalone FFmpeg binary. |

If optional resources are missing, the build may still succeed, but the app must report the dependency truthfully and provide a guided setup or fallback path.

## Runtime Ownership Decision

For the current release, Ollama is packaged as a managed external runtime, not as a bundled More AI engine. More AI can install the external Ollama runtime, start and stop it, repair stale process state, scan existing model manifests, and import usable Ollama models into selectors. The installer must not claim Ollama is bundled unless a future task explicitly approves redistribution, update policy, rollback behavior, license notices, and installer-size impact.

The More AI-owned CPU-safe local runtime path is llama.cpp / BitNet when `src-tauri\resources\bitnet_engine\llama-server.exe` is available. Release packaging may include that engine as an optional bundled resource, and diagnostics must identify it as the bundled More AI CPU-safe runtime. Compatible GGUF/BitNet models should prefer this path before requiring users to run LM Studio or another desktop app.

The dependency manifest is the source of truth for these distinctions. Runtime rows should carry both health status (`running`, `ready`, `warning`, `missing`, or unsupported/inventory-only guidance) and ownership mode (`bundled_more_ai`, `managed_external`, `guided_external`, `host_platform`, or `inventory_only`).

## DugBee Bee TTS Storage And Resources

Bee TTS has three separate filesystem roles:

- Executable script: release builds load `bee_server.py` from bundled Tauri resources. Dev/no-bundle builds may load the read-only source checkout fallback. Startup must not rewrite executable Python scripts into app data.
- Writable voice assets: Piper binary/model files, active Piper voice, Edge voice preference, and Bee voice write probes live under `%USERPROFILE%\.more_ai\bee`.
- App diagnostics: native startup logs, Bee launcher logs, and Python sidecar stdout/stderr live under the app-data logs folder, normally `%APPDATA%\com.trieross.more-ai\logs`.

The Bee `/health` and `/diagnostics` endpoints expose `script_source`, `script_path`, `python_path`, `log_dir`, `tts_storage_root`, `tts_storage_probe`, and `piper_voice_dir`. Release acceptance should fail if an installed EXE reports `script_source: source_checkout`, because that means the packaged resource was not used.

Installed startup acceptance must also collect `logs\frontend-startup-ready.json`. A passing clean-machine voice launch requires the frontend shell, DugBee strip, Talk To selector, and Bee TTS status to report `ready`. Web Speech fallback is allowed as an on-screen degraded state, but it is not a release-ready voice pass.

Because malformed or insufficiently checked Codex-launched command lines have triggered local security software in this workspace, browser/dev-server smoke and installed PowerShell smoke must follow `docs\AV_SAFE_VERIFICATION_RUNBOOK.md`. Do not treat an antivirus-blocked, interrupted, quarantined, or malformed-command run as release evidence.

When automated smoke is not safe to launch from Codex, use `docs\DUGBEE_TTS_LIVE_ACCEPTANCE_CHECKLIST.md` for a manual installed-app pass. It captures the same DugBee/TTS/weather/startup evidence without Codex starting Playwright, a dev server, or the installed EXE.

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

Not bundled by default:

- Large chat model weights.
- Large image, video, voice, and music model weights.
- GPU drivers, CUDA, ROCm, DirectML, or vendor-specific acceleration stacks.
- User API keys and paid provider credentials.
- Optional fully offline model packs unless the user explicitly exports one.

The default installer should be application-size focused but runtime-ready. On first run, More AI scans for existing models, imports what is already usable, and offers guided downloads for missing model weights.

## No Mock Or Fake Release Paths

Compiled EXE/MSI builds must use real application code, real Tauri commands, real runtime manifests, and real setup/download/import flows. Test fixtures are allowed only in `e2e\`, contract scripts, or other explicitly test-only locations.

Before packaging, `npm run test:release-packaging` checks that E2E-only globals and the mock Tauri bridge are not referenced from production `src\` or `src-tauri\src\` code. If that guard fails, stop the release and remove the test-only dependency from production code instead of hiding it behind installer conditionals.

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

## Installer Output Locations

After a successful release build, the MSI and EXE are written under the Tauri release bundle folder:

```text
G:\More AI by Trier OS\src-tauri\target\release\bundle
```

Current v1.0.8 installer locations:

```text
G:\More AI by Trier OS\src-tauri\target\release\bundle\msi\More AI by Trier OS_1.0.8_x64_en-US.msi
G:\More AI by Trier OS\src-tauri\target\release\bundle\nsis\More AI by Trier OS_1.0.8_x64-setup.exe
```

Future versioned builds should follow the same pattern:

```text
src-tauri\target\release\bundle\msi\More AI by Trier OS_<version>_x64_en-US.msi
src-tauri\target\release\bundle\nsis\More AI by Trier OS_<version>_x64-setup.exe
```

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

- The installed desktop process must be `MoreAI.exe`. `tauri-app.exe` is a legacy development/package default and must not be the shipped app binary name.
- The `.exe` installer file must show the More AI icon in Windows Explorer.
- The `.msi` installer must use More AI branding where Windows Installer allows it.
- Opening either installer must show More AI by Trier OS branding and More AI logo artwork, not the default Tauri, NSIS, Wix, or Windows placeholder visuals.
- If the More AI logo changes, regenerate `src-tauri\icons\icon.ico`, the PNG icon set, and the installer BMP artwork before building the release.
- The branding files must be checked as part of release verification before hashes are recorded.

## Installer Visual And Launch Validation

Before marking an installer release-ready, validate both installer families on a clean Windows profile at 100%, 125%, and 150% Windows display scaling:

- 100% Windows display scaling.
- 125% Windows display scaling.
- 150% Windows display scaling.

For each scaling level, capture the welcome, install-location, progress, finish, and launch-from-finish screens. Pass criteria:

- More AI logo and name are visible.
- No default Wix/NSIS/Tauri placeholder art is visible.
- No installer text overlaps, clips, or bleeds through branded artwork.
- The installer file and installed app show the More AI icon in Explorer, Start Menu, and taskbar.
- Launch from the installer finish screen works, or the launch checkbox/button is disabled for that installer until fixed.
- Launch from Start Menu and the install directory works after reboot.

Until the MSI passes those checks, keep NSIS EXE as the recommended installer and keep MSI marked blocked in `release-artifacts.json`.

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

After that, run the full release build or the faster `-UseExistingRuntimeZips` build to produce MSI/EXE installers.

## Verification Commands

Minimum release verification used for the current package:

```powershell
npm run typecheck
npm run test:release-packaging
npm run test:db-health
npm run test:migrations
npm run test:runtime-dependencies
npm run test:coe-music

Set-Location "G:\More AI by Trier OS\src-tauri"
cargo check

Set-Location "G:\More AI by Trier OS"
.\scripts\build-release.ps1 -UseExistingRuntimeZips
```

Additional release candidates should also run the broader app gates when time allows:

```powershell
npm run lint
npm run build
npm run e2e
npm run test:clean-machine-acceptance
npm run test:db-health
npm run test:db-upgrade-profile
npm run test:db-installed-startup
npm run test:migrations
```

Database health is a release blocker. A candidate must not ship if clean-profile startup produces a DB recovery dialog, active `*.live-recovery.db` usage, modified-applied-migration error, degraded `keys.db`, or readonly/locked WAL/SHM diagnostics. Use Settings > Local LLM > Database Health or `npm run test:db-health` to capture redacted DB evidence before packaging. Use `npm run test:db-upgrade-profile` to prove a real SQLx-style older profile upgrades to the current migration set, and `npm run test:db-installed-startup` to launch the packaged EXE with `MOREAI_DB_APP_DATA_DIR` pointed at an isolated clean DB root under `test-results\db-startup-smoke`. The smoke test must not move, rename, or delete the current user's live app-data profile.

Each successful `scripts\build-release.ps1` run writes:

```text
src-tauri\target\release\bundle\release-resources-manifest.json
src-tauri\target\release\bundle\release-artifacts.json
```

`release-resources-manifest.json` lists the runtime/resource files injected into the Tauri bundle. `release-artifacts.json` records MSI/EXE file names, sizes, SHA-256 hashes, the recommended installer, and the current MSI release status.

## Signing And Integrity Gate

Before an installer is promoted outside internal testing:

- Sign the recommended installer and any equal public installer with the approved Trier OS code-signing certificate.
- Preserve unsigned internal artifacts separately from signed release artifacts.
- Recompute SHA-256 hashes after signing and update `release-artifacts.json`.
- Verify the signed installer hash on a clean Windows machine before publishing.
- Confirm Windows SmartScreen, Defender, and Bitdefender do not quarantine the signed installer or installed `MoreAI.exe`.
- Keep the hash, signing certificate subject, timestamp authority, and verification date in the release evidence bundle.

Do not reuse hashes from unsigned artifacts as customer-facing integrity evidence.

## Current v1.0.8 Release Artifacts

Built on 2026-06-10 using `.\scripts\build-release.ps1 -UseExistingRuntimeZips` after rebuilding the ACE-Step music runtime and applying the installed-machine hardening pass for Ollama readiness, FFmpeg download recovery, and hidden Windows child processes.

Current release hold as of 2026-06-15: do not promote the current MSI/EXE as release-ready. External installed-machine testing confirmed Chat works, but IDE Orchestra fails immediately with DeepSeek V4 Pro selected as orchestrator, worker assignment does not happen, IDE Manual multi-agent command execution can hang while running commands, and the IDE file explorer does not refresh when agents create files. Resume release packaging only after these IDE blockers are reproduced, fixed at root cause, and verified on an installed build.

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
