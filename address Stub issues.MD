# Address Stub Issues
*Owner: Doug Trier / Trier OS*
*Created: 2026-05-30*
*Purpose: Items that are stubs in the codebase requiring external credentials, third-party API setup, or significant infrastructure before they can be fully built. These are NOT "coming soon" — they are blocked on specific external dependencies listed below.*

---

## STUB-001: YouTube OAuth & Upload
**Files:** `src-tauri/src/commands/p2p/recording.rs` — `youtube_oauth_start()`, `upload_to_youtube()`
**What it needs:**
- Google Cloud Console project with YouTube Data API v3 enabled
- OAuth 2.0 Client ID and Client Secret stored in keys.db
- Redirect URI configured in Google Console matching the app's local callback
**How to unblock:** Provide a Google Cloud OAuth client ID and secret. Once available, the implementation can use the `google_youtube3` or `reqwest` OAuth flow to authenticate and upload via YouTube Data API v3.
**Current behavior:** Returns actionable error asking user to configure YouTube credentials.

---

## STUB-002: Audio Transcription (Whisper)
**Files:** `src-tauri/src/commands/p2p/recording.rs` — `transcribe_recording()`
**What it needs:**
- Option A (cloud): OpenAI API key with Whisper access — can be built immediately if user has an OpenAI key
- Option B (local): Whisper model downloaded to `~/.more_ai/` (openai-whisper Python package, ~150MB for base model)
**How to unblock:** Option A is ready to build now using the existing OpenAI key infrastructure. Option B needs the whisper Python server added to image_server.py or a dedicated whisper_server.py on port 7879.
**Current behavior:** Returns actionable error: "Add an OpenAI API key or enable local Whisper to use transcription."

---

## STUB-003: Marketing Campaign Workers (Ad Platform Integrations)
**Files:** `src-tauri/src/commands/marketing.rs` — `dispatch_worker()`
**What it needs:**
- Facebook/Meta Business API credentials (app_id, app_secret, access_token)
- LinkedIn Marketing API credentials
- Twitter/X API v2 credentials
- Google Ads API credentials
**Note:** The "generate_text" worker CAN be built immediately using existing AI routing — only the actual social posting workers are externally blocked.
**How to unblock:** Text generation workers are being built. Social platform workers unblock when API credentials are provided.

---

## STUB-004: Skill Builder Worker Execution (Real Worker Dispatch)
**Files:** `src-tauri/src/commands/worker_dispatch.rs` — `dispatch_generate_3d()`
**What it needs:**
- 3D generation server was permanently removed per CLAUDE.md
- `generate_3d` worker route in worker_dispatch.rs points to port 7865 (Voice Changer — wrong port)
**How to unblock:** Remove `generate_3d` from worker_dispatch.rs since 3D Studio is permanently removed. Replace with an error that explains this capability was removed.

---

## STUB-005: Provenance Auto-Recording
**Files:** `src-tauri/src/commands/execution_intelligence.rs` — `record_provenance_node()`
**What it needs:**
- Identifying all code-generation points in agent_tools.rs where files are written
- Threading provenance data (model_id, session_id, file path, code block hash) through to the provenance store
**How to unblock:** This is fully buildable — no external dependencies. Requires identifying the 5-8 file-write callsites in agent_tools.rs and wiring `provenance_store::record(...)` at each one.
**Priority:** Build in next sprint.

---

## STUB-006: generate_instrumental_track
**Files:** `src-tauri/src/commands/p2p/recording.rs` — `generate_instrumental_track()`
**What it needs:**
- The music server (port 7861) running with ACE-Step loaded
- A dedicated endpoint for instrumental-only generation (no lyrics)
**How to unblock:** Wire to the existing `musicgen_server.py` /generate endpoint with empty lyrics and appropriate prompt. The music server already supports this — just needs the call wired.
**Priority:** Build immediately — infrastructure already exists.

---

*Items in this document will be moved to the main build queue once their external dependencies are resolved. None of these are permanent limitations — they are temporary blockers on third-party credentials or minor wiring work.*
