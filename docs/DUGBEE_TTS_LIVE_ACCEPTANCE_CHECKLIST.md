# DugBee TTS Live Acceptance Checklist

Created: 2026-06-19

Use this when Codex-launched commands are not safe because antivirus is watching process chains. The goal is to let Doug launch the app normally and collect evidence without Codex starting Playwright, PowerShell scripts, dev servers, or the installed EXE.

## Before Starting

- Close any old More AI windows normally.
- Do not run the Playwright smoke or installed PowerShell smoke from Codex during this pass.
- If Bitdefender alerts, stop and record the exact visible alert text before continuing.

## Manual Launch Evidence

1. Launch the installed More AI app normally from Windows.
2. Confirm the main app shell appears.
3. Confirm DugBee is visible.
4. Confirm the Talk To selector is visible.
5. Confirm Bee TTS status becomes `ready`, not just Web Speech fallback.
6. Confirm the diagnostics panel shows the active engine and does not hide Edge/Piper errors behind generic fallback text.
7. Confirm `logs\frontend-startup-ready.json` exists under the app-data logs folder and reports:
   - `appShellMounted: true`
   - `dugbeeMounted: true`
   - `talkToMounted: true`
   - `ttsStatus: ready`

## Bee TTS Checks

1. Open Bee diagnostics with the visible diagnostics button beside DugBee's TTS status.
2. Confirm `script_source` is `bundled_resource` for installed builds.
3. Confirm writable Bee assets are under `%USERPROFILE%\.more_ai\bee`.
4. Confirm logs are under `%APPDATA%\com.trieross.more-ai\logs`.
5. Run the `Gate` button from the Bee diagnostics UI.
6. Run the voice test button from the UI.
6. Pass criteria:
   - The live gate reports pass with `/diagnostics`, `/speak`, audio byte count, and active engine evidence.
   - The UI reports audio decode/playback success.
   - The active engine is shown.
   - Failure messages are actionable and mention Edge/Piper repair instead of silently falling back.

## DugBee Basics

Ask DugBee:

- `What is the name of the application?`
- `What is 10 times 10?`
- `Set a timer for 2 seconds.`
- `Set an alarm in 1 minute.`
- `Cancel all timers and alarms.`

Pass criteria:

- The app-name answer says More AI by Trier OS.
- Math answers 100.
- Timer and alarm cards appear.
- Due notices speak or visibly alert.
- Cancel removes/clears active reminders.

## Weather And Radar

Ask DugBee:

- `Any weather alerts?`
- `Any flood advisories?`
- `Is there a winter storm warning?`
- `Open the weather map.`
- `Show me radar.`
- `Show weather radar near Peoria Illinois.`

Pass criteria:

- Alert answers use the NWS/live-context path.
- Weather taxonomy does not claim snow/tornado/etc. from generic forecast data.
- Radar opens AI WebView.
- Known coordinates center the radar map.
- Unknown location opens the generic radar map with setup guidance.

## Popup And Layering

When a weather alert popup is visible:

- Dismiss remains clickable.
- Open NWS Details remains clickable.
- Popup stays above app UI and AI WebView content.
- DugBee roaming, diagnostics, and voice log do not create unreadable layering.

## Acceptance Boundary

This manual checklist can validate the remaining live behavior without Codex launching high-risk commands. The automated browser smoke and installed PowerShell smoke are still useful later, but they must be run only when Doug explicitly allows those exact commands.
