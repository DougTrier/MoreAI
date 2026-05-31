# Address Stub Issues
*Owner: Doug Trier / Trier OS*
*Created: 2026-05-30*
*Last updated: 2026-05-31 (Phase 12.2 reconciliation)*
*Purpose: Items requiring external credentials, third-party API setup, or infrastructure before they can be fully built. These are NOT "coming soon" — they are blocked on specific external dependencies.*

---

## STUB-001: YouTube OAuth & Upload
**Files:** `src-tauri/src/commands/p2p/recording.rs` — `youtube_oauth_start()`, `upload_to_youtube()`
**Status:** Still fail-closed at `recording.rs:1200-1213`. Unchanged.
**What it needs:** Google Cloud Console project with YouTube Data API v3, OAuth 2.0 Client ID/Secret in keys.db, redirect URI matching the app's local callback.
**Current behavior:** Returns actionable error asking user to configure YouTube credentials.

---

## STUB-002: Audio Transcription (Whisper)
**Files:** `src-tauri/src/commands/p2p/recording.rs` — `transcribe_recording()`
**Status:** ✅ No longer a stub. Real OpenAI Whisper path at `p2p/recording.rs:939-1001`.
**Current behavior:** Routes to OpenAI Whisper when key is present; actionable error when not.

---

## STUB-003: Marketing Campaign Workers (Ad Platform Integrations)
**Files:** `src-tauri/src/commands/marketing.rs` — `dispatch_worker()`
**Status:** Text workers now route through `model_completion` adapter (Phase 7.4, real AI call).
  Social publishing (Publish/Email workers) still fail-closed pending platform credentials.
  `NoopWorker` now returns `Skipped` not `Success` (Phase 1.13).
**What it needs for social posting:** Facebook/Meta, LinkedIn, Twitter/X, Google Ads API credentials.

---

## STUB-004: Skill Builder — generate_3d route removed
**Files:** `src-tauri/src/commands/worker_dispatch.rs`
**Status:** Resolved. The `generate_3d` worker dispatcher route was removed; unknown worker types fail closed at `worker_dispatch.rs:56-68`.

---

## STUB-005: Provenance Auto-Recording
**Files:** `src-tauri/src/commands/execution_intelligence.rs` — `record_provenance_node()`
**Status:** Automatic recording exists at `agent_tools.rs:2659-2676`. Governance hashes are now non-empty for all audit-chain append paths (Phase 2.1).
**Remaining:** Manual provenance annotations are labeled as manual, not automatic evidence (Phase 2.3).

---

## STUB-006: Instrumental Track Generation
**Files:** `src-tauri/src/commands/p2p/recording.rs` — `generate_instrumental_track()`
**Status:** ✅ No longer a stub. Local music server path at `p2p/recording.rs:1054-1103`.

---

## STUB-007: Voice Changer — RVC Inference (New)
**Files:** `voice_changer_server.py`
**Status:** Scaffold. Start blocked when voice profile selected (Phase 1.12, Phase 6.8).
  Health endpoint reports `inference_backend: unavailable`.
  Audio passthrough works (amplitude only); profile not applied.
**What it needs:** RVC model weights + real inference wiring. See Phase 6.8.

---

## STUB-008: PDF Export (Now Real — Phase 5.2)
**Files:** `src-tauri/src/commands/p2p/documents.rs`
**Status:** ✅ Real lopdf-based PDF export. Produces valid `%PDF-` output with Helvetica, paginated.

---

## STUB-009: P2P Merge — Trusted Sessions (Now Real — Phase 5.3)
**Files:** `src-tauri/src/commands/p2p/merge.rs`
**Status:** ✅ Trusted merge sessions with opaque session IDs, canonicalized paths, boundary checks.

---

*Items are removed or updated when their status changes. None are permanent limitations.*
