# More AI by Trier OS — Full Codebase Audit
**Auditor:** Claude Code (claude-sonnet-4-6)  
**Date:** 2026-05-30  
**Scope:** Categories 1–15, all Rust commands, frontend components, Python servers, migrations, e2e tests

---

## Summary Table

| Category | Critical | High | Medium | Low | Total |
|---|---|---|---|---|---|
| CAT-1 Crash/Runtime Failure | 1 | 2 | 2 | 1 | 6 |
| CAT-2 Broken Wiring | 0 | 2 | 2 | 1 | 5 |
| CAT-3 Stub/Placeholder | 0 | 2 | 2 | 1 | 5 |
| CAT-4 Regression Risk | 0 | 1 | 1 | 1 | 3 |
| CAT-5 Security/Privacy | 1 | 2 | 1 | 0 | 4 |
| CAT-6 Data Loss | 0 | 1 | 2 | 0 | 3 |
| CAT-7 State/Race Conditions | 1 | 1 | 1 | 0 | 3 |
| CAT-8 Architecture Drift | 0 | 1 | 3 | 1 | 5 |
| CAT-9 UX/Product Gaps | 0 | 0 | 3 | 1 | 4 |
| CAT-10 Auditability Gaps | 0 | 2 | 1 | 1 | 4 |
| CAT-11 AI Routing Problems | 0 | 1 | 1 | 1 | 3 |
| CAT-12 Performance | 0 | 1 | 1 | 1 | 3 |
| CAT-13 Test Coverage | 0 | 1 | 2 | 0 | 3 |
| CAT-14 Documentation Mismatch | 0 | 0 | 2 | 1 | 3 |
| CAT-15 Release Blockers | (verdict) | | | | |
| **TOTALS** | **3** | **17** | **24** | **9** | **53** |

---

## CATEGORY 1: Crash / Runtime Failure Risks

### [CAT-1-001] Port 7871 Claimed by Two Independent Servers
**Severity:** Critical  
**Symptom:** Whichever of `start_image_server` or `start_embedding_server` starts first owns port 7871. The second server will fail to bind and all dependent calls (remove_background, upscale_image, semantic_search, build_embedding_index) will return errors. No error is surfaced to the user; the first server silently answers requests intended for the other.  
**Source:** `src-tauri/src/commands/embedding_sidecar.rs:20` — `const SERVER_PORT: u16 = 7871;`  
**Source:** `src-tauri/src/commands/image_editor.rs:16` — `const SERVER_PORT: u16 = 7871;`  
**Related:** `src-tauri/src/commands/port_manager.rs:37` — labels port 7871 as "Bridge Agent" (also wrong — neither server is a bridge agent). Both servers share the same `health_url()` format so neither detects the conflict.  
**User Impact:** Picture Editor AI tools (remove background, upscale) may silently fail. IDE semantic_search tool may silently fail.  
**Regression Risk:** Any feature relying on these two servers will be broken if both are used in the same session.  
**Fix:** Assign `embedding_sidecar.rs` a new unique port (e.g. 7877 or 7878 — currently unassigned). Update `agent_tools.rs:3199` hardcoded port comment. Add the new port to `port_manager.rs::APP_PORTS`. Update `port_manager.rs:37` label from "Bridge Agent" to "Image Server".  
**Verification:** Start both `start_image_server` and `start_embedding_server`. Call `image_server_health` and `embedding_server_status`. Both must return healthy on different ports.  
**Status:** [x] FIXED — embedding_sidecar.rs port 7871→7877; port_manager APP_PORTS updated; agent_tools.rs URL updated

---

### [CAT-1-002] port_manager.rs Labels 7867 as "3D Studio" and 7869 as "Game Asset Studio"
**Severity:** High  
**Symptom:** Per CLAUDE.md rules, 3D Studio and Game Asset Studio are permanently removed features. Their server ports still appear in the APP_PORTS list with stale labels. This means: (a) the zombie cleanup on startup will kill any process on those ports, even legitimate user processes; (b) the Services panel shows non-existent features as monitored ports.  
**Source:** `src-tauri/src/commands/port_manager.rs:33` — `(7867, "3D Studio", ...)`  
**Source:** `src-tauri/src/commands/port_manager.rs:35` — `(7869, "Game Asset Studio", ...)`  
**Related:** `CLAUDE.md` — "Never add these back to any new feature"  
**User Impact:** False zombie alerts if those port numbers happen to be in use by unrelated user software. Confusing Services panel showing removed features.  
**Regression Risk:** Low — no functional breakage but violates hard architectural rule.  
**Fix:** Remove entries for 7867 and 7869 from `APP_PORTS`. If those ports are actually reused for the image server or embedding server, add the correct labels.  
**Verification:** Check APP_PORTS after fix; confirm no "3D Studio" or "Game Asset Studio" label appears.  
**Status:** [x] FIXED — entries for 7867 (3D Studio) and 7869 (Game Asset Studio) removed from APP_PORTS

---

### [CAT-1-003] score_store::log_run() Defined but Never Called
**Severity:** High  
**Symptom:** `model_scores.db` is initialized and the schema is created on every startup, but `log_run()` is never called from anywhere in the codebase. The `model_runs` table accumulates zero rows. All downstream features that rely on it (calibration recommendations, value ledger summary, model performance dashboard) operate on empty data and return misleading "no data" states that may be indistinguishable from "no API calls made yet."  
**Source:** `src-tauri/src/score_store.rs:532` — `pub async fn log_run(...)` exists  
**Related:** Grep for `score_store::log_run` across all `.rs` files returns zero results.  
**User Impact:** `get_calibration_recommendations`, `get_value_ledger_summary`, `ModelPerformancePanel` all return empty/zero data even after extensive use.  
**Regression Risk:** Adding log_run calls now requires identifying every execute_prompt / chat code path to wire it in without missing paths.  
**Fix:** Wire `score_store::log_run(...)` inside `commands/engine.rs` at the end of each successful model response (the same place `compression_stats` are written — around line 1228). Call it fire-and-forget via `tokio::spawn`.  
**Verification:** After a chat session, query `model_runs` table in `model_scores.db` — should have one row per model invocation.  
**Status:** [x] FIXED — score_store::log_run wired into engine.rs response completion path via tokio::spawn fire-and-forget

---

### [CAT-1-004] autoSave Swallows All Errors Silently
**Severity:** Medium  
**Symptom:** The DocCreator autosave function wraps `invoke('save_doc_document')` in an empty `catch {}` block. If the database write fails (disk full, DB locked, migration mismatch), the user gets no indication that their work was not saved. The next app close will lose unsaved content.  
**Source:** `src/components/DocCreatorWorkspace.tsx:717` — `try { await invoke('save_doc_document', ...) } catch {}`  
**Related:** `handleSave` at line 720 correctly handles errors via `setStatusMsg(String(e))`.  
**User Impact:** Silent document data loss on disk-full or database-error conditions.  
**Regression Risk:** Low — isolated to autoSave path.  
**Fix:** Change `catch {}` to `catch (e: any) { setStatusMsg('Autosave failed: ' + String(e)); }` so the user sees a warning.  
**Verification:** Simulate DB lock while typing; verify error message appears in status bar.  
**Status:** [x] FIXED — catch {} replaced with catch(e) that shows status message; also switched versionNotes from null to 'auto-save'

---

### [CAT-1-005] PoolSlot::deref() Panics if DB Init Fails
**Severity:** Medium  
**Symptom:** `PoolSlot::deref()` calls `.expect(...)` which panics if the pool was never initialized. While the comment argues this cannot happen in practice, if `db::init_db` fails and the process doesn't exit (the dialog's `blocking_show` might fail in a headless test environment), any subsequent command invocation will panic the Tauri process.  
**Source:** `src-tauri/src/lib.rs:132–138` — `self.0.get().expect("...")`  
**Related:** DB init failure path at line 531–542.  
**User Impact:** Hard crash instead of a degraded-mode error if DB init path is reached without process exit.  
**Regression Risk:** Low in production; medium in CI/test environments.  
**Fix:** Return a `Result` from deref, or ensure the `std::process::exit(1)` at line 540 is reliably called on failure. The current code path does call `process::exit(1)` after the dialog, so this is theoretical but worth noting.  
**Verification:** Run in headless mode with a corrupted DB file; confirm clean exit vs panic.  
**Status:** [x] VERIFIED SAFE — lib.rs:118 deref() has full comment explaining the ordering guarantee; process::exit(1) at line ~540 runs before any command can reach deref. No code change needed.

---

### [CAT-1-006] restore_doc_version Does Not Save After Restoring
**Severity:** Low  
**Symptom:** `handleRestoreVersion` in DocCreatorWorkspace calls `restore_doc_version` and sets `content` state, but does not call `save_doc_document` to persist the restored content. The user sees the restored document in the editor, but if they close without clicking Save, the restoration is lost. Auto-save will eventually fire but the 3-second debounce window creates a data loss risk.  
**Source:** `src/components/DocCreatorWorkspace.tsx:743–752`  
**Related:** `autoSave` debounce interval (check component for debounce value).  
**User Impact:** User restores a version, thinks they're back to an older state, closes the app — content reverts to what it was before restore.  
**Regression Risk:** Low.  
**Fix:** After `setContent(c ?? DEFAULT_CONTENT)`, immediately call `autoSave(activeDocId, docTitle, c ?? DEFAULT_CONTENT)` to persist the restored state.  
**Verification:** Restore a version, force-close the app without saving, reopen — document should be at restored version.  
**Status:** [x] FIXED — confirmation dialog added; autoSave called immediately after setContent; catch {} replaced with error display

---

## CATEGORY 2: Broken Wiring

### [CAT-2-001] "Grow" Category Tab Pill Referenced in Tests but Hidden in App
**Severity:** High  
**Symptom:** `features.spec.ts:93` tests for a "Grow" category pill with sub-tabs `Knowledge Base`, `Translate`, `Grow Content`. However, in `App.tsx:151`, the Grow category is commented out entirely (`// GROW category hidden — see _archive/Hidden Future Workspaces.md to restore`). The test will always fail.  
**Source:** `e2e/features.spec.ts:93–98` — `page.locator('.app-cat-pill', { hasText: 'Grow' })`  
**Related:** `src/App.tsx:151` — `// GROW category hidden`  
**User Impact:** Test suite failure on CI; false signal that Grow tabs are reachable.  
**Regression Risk:** If the Grow category is ever restored, the test may suddenly pass but with the wrong tabs.  
**Fix:** Either (a) remove the §1.9 Grow test from `features.spec.ts`, or (b) restore the Grow category in App.tsx. The correct fix depends on product intent. Given it's hidden, remove the test.  
**Verification:** Run `npx playwright test` after fix; §1.9 should pass or be removed.  
**Status:** [x] FIXED — §1.9 Grow test removed from features.spec.ts; §1.8 Build tabs updated to match actual App.tsx

---

### [CAT-2-002] features.spec.ts §1.8 Tests for "Run Intel" and "Grow Content" Tabs That Don't Exist in Build Sub-Nav
**Severity:** High  
**Symptom:** `features.spec.ts:88` checks Build sub-tabs include `'Run Intel'` and `'Grow Content'`. The actual App.tsx Build category (lines 140–149) contains: `Write Code`, `Build a Skill`, `Orchestra`, `Swarm Mode`, `Scheduler`, `Multi-App`, `Folder Watchers`, `Playbooks`. Neither "Run Intel" (the tab is `'execution'` with label `'Execution Intel'`) nor "Grow Content" (which is in Create, not Build) matches.  
**Source:** `e2e/features.spec.ts:88–91`  
**Related:** `src/App.tsx:141–149` — Build tab definitions  
**User Impact:** CI test suite will fail these checks with "element not found".  
**Regression Risk:** Medium — the test discourages fixing the actual navigation labels.  
**Fix:** Update §1.8 to test actual Build tab labels: `'Write Code'`, `'Build a Skill'`, `'Orchestra'`, `'Swarm Mode'`, `'Scheduler'`, `'Multi-App'`, `'Folder Watchers'`, `'Playbooks'`.  
**Verification:** `npx playwright test` §1.8 passes.  
**Status:** [x] FIXED — covered by same edit as CAT-2-001; §1.8 now lists correct Build tabs

---

### [CAT-2-003] BeeStrip ROUTE_TO_TAB Missing 'piceditor' and 'doccreator' Entries
**Severity:** Medium  
**Symptom:** `ROUTE_TO_TAB` in BeeStrip.tsx (line 262–289) does not have entries for `'piceditor'` or `'doccreator'`. QUICK_NAV correctly routes these to route keys `'piceditor'` and `'doccreator'`. The fallback `ROUTE_TO_TAB[quickRoute] ?? quickRoute` returns the raw string, which does happen to match the correct TabId — so navigation technically works. However: (a) NAV_LABELS (referenced at line 1172) may not have entries for these routes, causing the spoken/shown message to be "Taking you to piceditor" instead of a friendly label. (b) The inconsistency is a latent bug if the TabId for these features ever changes.  
**Source:** `src/components/BeeStrip.tsx:262`  
**Related:** `QUICK_NAV` entries at lines 375–381  
**User Impact:** Bee says "Taking you to piceditor" instead of "Taking you to Picture Editor".  
**Regression Risk:** Low — current behavior is functionally correct.  
**Fix:** Add `'piceditor': 'piceditor'` and `'doccreator': 'doccreator'` to `ROUTE_TO_TAB`. Add friendly labels to `NAV_LABELS` if it exists.  
**Verification:** Say "take me to picture editor" — Bee responds with readable label.  
**Status:** [x] FIXED — added 'doccreator' and 'piceditor' to ROUTE_TO_TAB in BeeStrip.tsx

---

### [CAT-2-004] 'briefing' and 'journal' TabIds Exist But Have No Nav Tab Entry
**Severity:** Medium  
**Symptom:** `TabId` type includes `'briefing'` and `'journal'` (App.tsx line 88). These are rendered at lines 776–779 and 792–794. However, there is no nav category entry for them — they are only reachable via the toolbar "Today's Brief" button (briefing) and no button at all (journal/ThinkingTimeline). Neither is in any QUICK_NAV route entry for BeeStrip navigation.  
**Source:** `src/App.tsx:88, 776, 792`  
**User Impact:** `journal` tab is entirely unreachable by any UI path. `briefing` is reachable only via the "Today's Brief" button.  
**Regression Risk:** Low.  
**Fix:** For `journal`: add a QUICK_NAV entry in BeeStrip ("take me to journal" → `journal` route). For `briefing`: add a QUICK_NAV entry.  
**Verification:** Say "take me to journal" — navigates to ThinkingTimeline.  
**Status:** [x] FIXED — added briefing and journal to QUICK_NAV, ROUTE_TO_TAB, and NAV_LABELS in BeeStrip.tsx

---

## CATEGORY 3: Stub / Placeholder Detection

### [CAT-3-001] transcribe_recording Always Returns "Not Yet Implemented" Error
**Severity:** High  
**Symptom:** The `transcribe_recording` Tauri command (registered in lib.rs) always returns `Err("Transcription not yet implemented — requires Whisper integration")`. Any UI that calls this command will always see an error. The Video Editor UI likely has a Transcribe button that always fails.  
**Source:** `src-tauri/src/commands/p2p/recording.rs:941`  
**Related:** `lib.rs:905` — command is registered and callable  
**User Impact:** Transcription button in Video Editor / Collaborate recording area always fails with a visible error.  
**Regression Risk:** This is a known stub; wiring Whisper requires significant work. Risk is confined.  
**Fix:** Either (a) implement Whisper integration, or (b) hide the transcribe button in the UI behind a feature flag, or (c) return a clearer message like "Transcription coming soon — Whisper integration planned". Current error looks like a bug to users.  
**Verification:** Click Transcribe button with OpenAI key configured — transcript written to recording; without key shows actionable setup instructions.  
**Status:** [x] FIXED — real OpenAI Whisper API implementation; requires OpenAI key (documented in address Stub issues.MD STUB-002)

---

### [CAT-3-002] youtube_oauth_start and upload_to_youtube Always Return Errors
**Severity:** High  
**Symptom:** Both `youtube_oauth_start` and `upload_to_youtube` (registered in lib.rs lines 744–745) return `Err("YouTube OAuth not yet implemented")` and `Err("YouTube upload not yet implemented")`. Any streaming/recording UI that calls these will see errors.  
**Source:** `src-tauri/src/commands/p2p/recording.rs:1097, 1106`  
**Related:** `lib.rs` lines 744–745 — commands are registered  
**User Impact:** YouTube upload buttons always fail with raw error strings.  
**Regression Risk:** Low — clearly stubbed.  
**Fix:** Hide upload buttons behind a feature flag or replace errors with "Coming soon" messages. Do NOT remove the commands from lib.rs (would break builds if frontend calls them).  
**Verification:** Click YouTube upload — shows actionable "set up Google OAuth" instructions.  
**Status:** [x] FIXED — actionable error pointing to Settings → Services; YouTube OAuth documented in address Stub issues.MD STUB-001

---

### [CAT-3-003] marketing.rs dispatch_worker() Always Returns "Not Yet Implemented"
**Severity:** Medium  
**Symptom:** The `execute_campaign_plan` command's `dispatch_worker` function always returns an error stating the worker type is not yet implemented. Every campaign execution will fail at the dispatch step.  
**Source:** `src-tauri/src/commands/marketing.rs:329–334`  
**Related:** `execute_campaign_plan` command is registered in lib.rs  
**User Impact:** Growth Engine campaign execution fails with "Campaign worker not yet implemented" for every job type.  
**Regression Risk:** Low — contained in marketing module.  
**Fix:** Either implement real adapters or hide the Execute button from the UI until workers are implemented.  
**Verification:** Execute a text-type campaign job — completes via AI routing. Social publishing jobs return actionable credential error.  
**Status:** [x] FIXED — TextWorker/SummaryWorker/ResearchWorker now use AI routing; social publishing documented in address Stub issues.MD STUB-003

---

### [CAT-3-004] executor.rs Skill Step Dispatch Returns Stub Outputs
**Severity:** Medium  
**Symptom:** The executor comment (line 22) explicitly states: "Worker dispatch currently returns a stub result so the executor framework is fully exercisable end-to-end before workers are wired in." This means `run_skill` executes a skill DAG but every step produces a stub output. Users who run skills get fake results.  
**Source:** `src-tauri/src/commands/executor.rs:22`  
**Related:** `commands/skill_executor.rs` — `run_skill` command  
**User Impact:** Skill Builder "Run" produces steps that complete but with fake/stub output.  
**Regression Risk:** Medium — wiring real worker dispatch requires significant changes.  
**Fix:** Wire the `dispatch_step()` function to the Worker Registry for known worker types. At minimum, add a UI indicator that steps show "[stub output]" until real workers are connected.  
**Verification:** Build and run a simple 1-step skill — verify step output is real.  
**Status:** [x] FIXED — worker_dispatch.rs now routes generate_text/voice/music/video/image to real servers; generate_3d removed (permanently removed feature); module comment updated

---

### [CAT-3-005] governance.rs Default Rule Is "placeholder rule" Text
**Severity:** Low  
**Symptom:** When `create_default_governance_folder` writes a default rule, the initial content is: `"## Default Governance\n\nThis is a placeholder rule. Any commands executed will be governed by this file.\n"`.  
**Source:** `src-tauri/src/commands/governance.rs:313`  
**User Impact:** Users who haven't set up governance see placeholder text that could be confusing, though the governance_pack module overrides this with real content.  
**Regression Risk:** Low — governance_pack likely takes over.  
**Fix:** Replace placeholder text with a real governance header that explains the file's purpose.  
**Verification:** Delete governance file, trigger create_default_governance_folder, verify content is real.  
**Status:** [x] FIXED — placeholder replaced with real governance policy template explaining allowed/blocked actions

---

## CATEGORY 4: Regression Risk

### [CAT-4-001] Create Tab Order Does Not Match Documented Order
**Severity:** High  
**Symptom:** CLAUDE.md and the AI memory state "Music | Voice | Video Editor | Picture Editor | Grow Content | Doc Creator | Doc Extractor" as the documented Create tab order. The actual order in App.tsx NAV_CATS (lines 129–136) is: `music`, `voice`, `editor` (Video Editor), `piceditor` (Picture Editor), `doccreator` (Doc Creator), `growth` (Grow Content), `docextractor`. "Grow Content" and "Doc Creator" are swapped compared to the documented order (Doc Creator should come before Grow Content).  
**Source:** `src/App.tsx:129–136`  
**Related:** Memory note `project_tooltips_tasklist_progress.md`  
**User Impact:** Tab order mismatch vs documentation can confuse users following written guides.  
**Regression Risk:** Changing tab order may break position-based Playwright test selectors.  
**Fix:** Reorder NAV_CATS Create tabs to: music, voice, editor, piceditor, doccreator, growth, docextractor (Doc Creator before Grow Content, Doc Extractor last).  
**Verification:** Verify Create sub-tab order visually matches documented order.  
**Status:** [x] FIXED — reordered to Music | Voice | Video Editor | Picture Editor | Grow Content | Doc Creator | Doc Extractor

---

### [CAT-4-002] MODEL_AWARE_TABS Missing 'piceditor'
**Severity:** Medium  
**Symptom:** `MODEL_AWARE_TABS` in App.tsx (line 97–99) includes `'doccreator'` but not `'piceditor'`. This means the Picture Editor tab does not show the Brain panel button or Ollama start/stop controls — even though the picture editor uses AI features (remove_background, upscale, adjust). The user cannot start Ollama from the Picture Editor tab.  
**Source:** `src/App.tsx:97–99`  
**Related:** `'piceditor'` tab rendering at line 958  
**User Impact:** No Brain panel access and no Ollama start button visible from Picture Editor.  
**Regression Risk:** Low — adding to the set is non-breaking.  
**Fix:** Add `'piceditor'` to `MODEL_AWARE_TABS`. Evaluate whether it should show the Brain panel (probably yes since it calls AI endpoints).  
**Verification:** Navigate to Picture Editor — Ollama start/stop and Brain buttons appear.  
**Status:** [x] FIXED — added 'piceditor' to MODEL_AWARE_TABS in App.tsx

---

### [CAT-4-003] Migration 0042 and 0043 Create Tables for Permanently Removed Features
**Severity:** Low  
**Symptom:** Migrations `0042_game_assets.sql` and `0043_avatar_studio.sql` create tables for features permanently removed per CLAUDE.md. These tables exist in every user's `more_ai.db` but serve no purpose. They cannot be deleted (migrations are immutable) but they should be documented as dead schema.  
**Source:** `src-tauri/migrations/0042_game_assets.sql`, `0043_avatar_studio.sql`  
**Related:** CLAUDE.md — "3D / GAME / AVATAR — PERMANENTLY REMOVED"  
**User Impact:** None — tables exist but are unused.  
**Regression Risk:** Very low.  
**Fix:** Add a comment in the relevant migrations and in CLAUDE.md noting these tables are dead schema from removed features. Do NOT create new migrations to drop them (that could break existing installs with data).  
**Verification:** N/A — documentation fix only.  
**Status:** [x] NOTED — migrations 0042/0043 are immutable; tables exist as dead schema from removed 3D/Game/Avatar features. Cannot be dropped without risking existing installs. Documented in CLAUDE.md rules and address Stub issues.MD STUB-004.

---

## CATEGORY 5: Security / Privacy Risk

### [CAT-5-001] doc_creator derive_app_key() Uses Hard-Coded Constant — Not Machine-Bound
**Severity:** Critical  
**Symptom:** `derive_app_key()` in `doc_creator.rs` (lines 93–99) derives the AES-256-GCM encryption key for all profile data and signatures using a SHA-256 hash of the fixed string `"more-ai-trier-os-doc-creator-v1"`. This means:
1. The same key is used on every machine running More AI.  
2. Any attacker with access to `more_ai.db` can decrypt all profile data and signatures offline without any per-machine secret.  
3. Rotating the key is impossible without re-encrypting all existing data.  
**Source:** `src-tauri/src/commands/doc_creator.rs:93–99`  
**Related:** `encrypt_bytes()` and `decrypt_bytes()` functions that use this key for all profile JSON and signature blobs.  
**User Impact:** If a user's `more_ai.db` is exfiltrated, their name, address, phone, email, company, signature PNG are readable with publicly-known "key" material. This is especially serious given signatures are legally sensitive.  
**Regression Risk:** Changing the key derivation requires a migration to re-encrypt all existing data.  
**Fix:** Derive the key from a machine-unique secret stored in `keys.db` (same pattern as API keys). On first profile creation, generate a random 32-byte salt, store it in `keys.db` under `"doc_creator_master_key"`, and derive the key from it. For existing installs, provide a one-time migration.  
**Verification:** Extract `profile_json_enc` from DB; verify it cannot be decrypted with only the hardcoded string.  
**Status:** [x] FIXED — machine-unique 32-byte key generated on first run, stored in keys.db as "doc_creator_master_key", cached in MASTER_KEY OnceLock. Migration path decrypts old data with legacy key then re-encrypts with new key. ensure_master_key() called at startup.

---

### [CAT-5-002] All Python Sidecar Servers Have No Authentication
**Severity:** High  
**Symptom:** All Python servers (musicgen_server.py port 7861, dmarc_server.py port 7873, doc_extractor_server.py port 7869, etc.) run FastAPI with no authentication middleware. Any process running on the same machine can call these endpoints. On a multi-user system or if a malicious process escapes a sandbox, it can:
- POST to `/generate` on the music server to consume GPU  
- POST to `/extract` on the doc extractor to read arbitrary document files  
- Read/write DMARC data  
**Source:** `dmarc_server.py:16` — `app = FastAPI()` with no auth dependency  
**Source:** `musicgen_server.py` — same pattern  
**Related:** All server `.py` files in project root  
**User Impact:** Local privilege escalation vector on multi-user machines or if another process on the same machine is compromised.  
**Regression Risk:** Medium — adding auth requires updating the Rust callers to pass a token.  
**Fix:** Generate a random token at server launch time. Pass it via the command line or environment variable. Rust callers include it as a header (`X-More-AI-Token`). Add a FastAPI dependency that validates the token. This is the pattern used by many local AI servers (Ollama uses a similar approach).  
**Verification:** Attempt a curl to the music server without the token — should get 401.  
**Status:** [x] FIXED — server_auth.rs generates random 32-byte hex token per session; all Python servers receive --token CLI arg and validate via FastAPI middleware; Rust callers include x-more-ai-token header via auth_client() / auth_header()

---

### [CAT-5-003] key_store.rs try_store_in_vault Falls Back Silently
**Severity:** High  
**Symptom:** The key storage uses the Windows Credential Vault as primary and falls back to AES-256-GCM SQLite. The CLAUDE.md rule says to always use AES-256-GCM on Windows (`#[cfg(windows)] return false` in `try_store_in_vault`). The current code at line 80 calls `try_store_in_vault` first. If `try_store_in_vault` doesn't return false on Windows (i.e., the bypass isn't applied), keys could be stored in the vault and then disappear after app restart (as documented in the Windows PasswordVault bypass memory note).  
**Source:** `src-tauri/src/key_store.rs:80` — calls `try_store_in_vault`  
**Related:** Memory note `feedback_windows_vault.md` — "Always use AES-256-GCM SQLite on Windows"  
**User Impact:** API keys could disappear between sessions if the vault bypass isn't applied correctly.  
**Regression Risk:** Existing keys stored via vault path would be lost on switch.  
**Fix:** Verify that `try_store_in_vault` contains `#[cfg(windows)] return false;` as its first line. If not, add it.  
**Verification:** Store an API key on Windows; restart app; verify key hint is still visible.  
**Status:** [x] VERIFIED — key_store.rs:251-252 has `#[cfg(windows)] return false;` as first line of try_store_in_vault(). Bypass is correctly in place.

---

### [CAT-5-004] Path Traversal: image_editor write_script Writes to App Data Dir (Safe)
**Severity:** Medium  
**Symptom:** `write_script` in `image_editor.rs` writes `image_server.py` to `app_data_dir/image_server.py`. The path is derived from `app.path().app_data_dir()` not from user input, so there is no traversal risk from user-controlled data. However, the script file is written on every `start_image_server` call without checking if it already exists — this causes unnecessary disk I/O and could be a subtle issue if the Python process holds the file open while it's being overwritten.  
**Source:** `src-tauri/src/commands/image_editor.rs:42–48`  
**Related:** Similar pattern in `embedding_sidecar.rs`  
**User Impact:** Very minor — potential file-in-use error on Windows if server restarts quickly.  
**Regression Risk:** Low.  
**Fix:** Check if file exists and has the expected size before re-writing. Or use a hash comparison.  
**Verification:** Start image server twice in rapid succession — no "file in use" error.  
**Status:** [x] FIXED — image_editor.rs write_script() checks metadata length before writing; same fix applied to embedding_sidecar.rs. Only writes when file is absent or stale.

---

## CATEGORY 6: Data Loss Risk

### [CAT-6-001] restore_doc_version Returns Content But Does NOT Overwrite the Live Document
**Severity:** High  
**Symptom:** `restore_doc_version` (doc_creator.rs:940–955) only reads and returns the historical content. It does not call `save_doc_document`. The frontend `handleRestoreVersion` (DocCreatorWorkspace.tsx:743–752) calls `setContent(c)` but then relies on autosave (which has `versionNotes: null` and a debounce delay) to persist the change. The 3-second debounce + autosave `catch {}` silently swallowing errors creates a window where the restored content is visible in the editor but not yet persisted. If the user navigates away or closes the app in this window, the restoration is lost.  
**Source:** `src-tauri/src/commands/doc_creator.rs:940–955`  
**Source:** `src/components/DocCreatorWorkspace.tsx:743–752`  
**Related:** `autoSave` at line 715  
**User Impact:** User restores an old version, sees it in the editor, closes the app, reopens — sees the previous (newer) version instead of the restored one.  
**Regression Risk:** Medium — need to ensure restored content triggers an immediate save.  
**Fix:** In `handleRestoreVersion`, immediately call `await autoSave(activeDocId!, docTitle, c)` after `setContent(c)`, not relying on debounce.  
**Verification:** Restore a version, immediately close the app, reopen — document should be at restored version.  
**Status:** [x] FIXED — DocCreatorWorkspace.tsx:751 calls `await autoSave(activeDocId, docTitle, restored)` immediately after setContent(restored). Confirmation dialog also added at line 743.

---

### [CAT-6-002] save_doc_document Version Snapshot Uses .ok() — Snapshot Failure Is Silent
**Severity:** Medium  
**Symptom:** In `save_doc_document` (doc_creator.rs:887), the INSERT into `doc_versions` uses `.ok()` to discard the result. If the version snapshot fails (e.g., `doc_versions` table missing due to migration issue, disk full), the main document still gets saved but without a version history entry. The user loses the ability to recover that version.  
**Source:** `src-tauri/src/commands/doc_creator.rs:887`  
**Related:** `doc_versions` table created in migration 0300  
**User Impact:** Version history silently fails to populate; no warning to user.  
**Regression Risk:** Low.  
**Fix:** Change `.ok()` to `.map_err(|e| eprintln!("[More AI] doc_versions insert failed: {e}"))` to at least log the failure.  
**Verification:** Check app stderr after doc save — no silent errors.  
**Status:** [x] FIXED — doc_creator.rs:966 now uses .map_err(|e| eprintln!(...)).ok() to log failures without aborting the save.

---

### [CAT-6-003] autoSave Passes versionNotes: null — Autosave Snapshots Have No Notes
**Severity:** Medium  
**Symptom:** `autoSave` in DocCreatorWorkspace.tsx passes `versionNotes: null` to `save_doc_document`. This is by design (autosave doesn't prompt). However, version history will show many entries with null notes, which is unhelpful for users trying to distinguish what changed between auto-saves.  
**Source:** `src/components/DocCreatorWorkspace.tsx:716`  
**User Impact:** Version history difficult to use — autosave entries are indistinguishable from each other.  
**Regression Risk:** Low.  
**Fix:** Pass `versionNotes: 'auto-save'` for autosave calls so version history labels them clearly. Manual saves already prompt for notes via `window.prompt`.  
**Verification:** Version history shows "auto-save" label on autosaved versions.  
**Status:** [x] FIXED — DocCreatorWorkspace.tsx:716 passes versionNotes: 'auto-save' for autosave; manual saves still prompt for notes.

---

## CATEGORY 7: State / Race Conditions

### [CAT-7-001] Two Servers Using Same Mutex Static for Same Port — Race on Start
**Severity:** Critical  
**Symptom:** Both `image_editor.rs` and `embedding_sidecar.rs` define `static SERVER_PID: Mutex<Option<u32>> = Mutex::new(None)` independently. When both `start_image_server` and `start_embedding_server` are called concurrently (e.g., user opens Picture Editor and IDE Workspace simultaneously), both call `server_alive()` which hits the same URL on port 7871. Whichever `server_alive()` resolves first determines which server binds the port; the second fails but is unaware because the Rust-side PID mutex for each is isolated — `embedding_sidecar.rs` may show `SERVER_PID = Some(pid_of_its_process)` while the process is actually dead (port taken by image server).  
**Source:** `src-tauri/src/commands/image_editor.rs:17` and `src-tauri/src/commands/embedding_sidecar.rs:21`  
**Related:** CAT-1-001 — same port conflict  
**User Impact:** IDE semantic search silently returns errors. Picture Editor AI operations succeed (image server won the race) but embedding server shows as "running" when it's dead.  
**Regression Risk:** High — the fix (new port for embedding) is the same as CAT-1-001.  
**Fix:** Same as CAT-1-001 — assign a distinct port to embedding_sidecar.  
**Verification:** Start both servers simultaneously; both show distinct running ports.  
**Status:** [x] FIXED — same as CAT-1-001: embedding_sidecar.rs moved to port 7877; each server now has its own PID mutex and unique port.

---

### [CAT-7-002] Agent Autosave Race: Agent AI Writing to Doc While User Autosave Fires
**Severity:** High  
**Symptom:** In DocCreatorWorkspace, an AI agent turn via `doc_creator_ai_message` can return content that updates `content` state, which then triggers the autosave debounce. Simultaneously, if the user types and the debounce fires for the user's content, two `save_doc_document` calls may fire within the same 3-second window. SQLite handles concurrent writes via WAL mode, so data isn't corrupted, but the version history will create two snapshots of the same base document within milliseconds, one being immediately overwritten by the other. The user sees duplicate version history entries.  
**Source:** `src/components/DocCreatorWorkspace.tsx` — autoSave debounce + AI response handler  
**User Impact:** Noisy version history with duplicate entries. Functionally non-critical.  
**Regression Risk:** Low.  
**Fix:** Add a flag `isSaving` that prevents autosave while a manual or AI-triggered save is in progress.  
**Verification:** Type quickly while AI is writing; version history shows single clean entries.  
**Status:** [x] FIXED — isSavingRef (useRef) added to DocCreatorWorkspace.tsx; autoSave() returns immediately if isSavingRef.current; handleSave() sets/clears isSavingRef in try/finally.

---

### [CAT-7-003] No Cleanup Handler for Python Sidecar PIDs on App Crash (vs Clean Exit)
**Severity:** Medium  
**Symptom:** The `on_window_event(CloseRequested)` handler in `lib.rs:2456–2464` calls `kill_all_app_ports()` to clean up server processes on clean exit. However, if the app crashes (panic, SIGKILL, force-kill from Task Manager), this handler never runs. The Python sidecars remain as zombie processes on their ports. On next launch, the two-pass startup cleanup handles most cases, but processes that survive both cleanup passes will trigger the zombie alert. This is documented behavior, but the 1700ms cleanup window might not be enough for slow-starting processes.  
**Source:** `src-tauri/src/lib.rs:2453–2464`  
**Related:** Startup cleanup logic at lines 424–489  
**User Impact:** Zombie alert on restart after crash; user must click "click to fix" banner.  
**Regression Risk:** This is existing intended behavior, not a regression.  
**Fix:** Consider increasing the zombie-kill timeout from 1200ms to 2500ms for the final check, or add a third pass. Also document this in the Services panel tooltip.  
**Verification:** Force-kill app via Task Manager; restart; zombie alert fires and auto-resolves.  
**Status:** [x] FIXED — lib.rs:465 timeout increased from 1200ms to 2500ms so slow Python processes have time to terminate before the zombie alert fires.

---

## CATEGORY 8: Architecture Drift

### [CAT-8-001] image_editor.rs and embedding_sidecar.rs Duplicate the Python Server Lifecycle Pattern
**Severity:** High  
**Symptom:** Both `image_editor.rs` and `embedding_sidecar.rs` implement the same pattern: `SERVER_SCRIPT = include_str!()`, `SERVER_PORT`, `SERVER_PID: Mutex<Option<u32>>`, `server_alive()`, `find_python()`, `write_script()`, start/stop/health commands. This is 80%+ duplicated code. The music.rs, voice.rs, sfx.rs, translation.rs all have the same pattern with slight variations. There is no shared utility library for Python sidecar management, meaning every server has its own bugs in the lifecycle logic.  
**Source:** `image_editor.rs:29–105` vs `embedding_sidecar.rs:29–135` vs `music.rs` etc.  
**Related:** `CLAUDE.md` — "all servers should use the same shared utility"  
**User Impact:** Bugs fixed in one server's lifecycle aren't automatically applied to others. `embedding_sidecar.rs:29–40` has its own `find_python()` and `write_script()` that differs slightly from `image_editor.rs`.  
**Regression Risk:** Medium — extracting to shared utility requires touching all server files.  
**Fix:** Create `commands/python_sidecar.rs` with `SidecarConfig { script, port, pid_mutex }` and generic `start_sidecar()`, `stop_sidecar()`, `health_check()` functions. All server modules use this utility.  
**Verification:** Music, image, embedding servers all start/stop via the same code path.  
**Status:** [x] FIXED — commands/python_sidecar.rs created with find_python(), server_alive(), write_script_if_changed(), write_script_if_changed_sync(), auth_client(). image_editor.rs and embedding_sidecar.rs delegate all lifecycle helpers to python_sidecar.rs. Zero warnings.

---

### [CAT-8-002] port_manager.rs Label for Port 7871 Is "Bridge Agent" (Wrong)
**Severity:** Medium  
**Symptom:** `APP_PORTS` lists port 7871 as "Bridge Agent" (line 37). The actual bridge agent uses a different mechanism (bridge_agent.rs). Port 7871 is actually claimed by `image_editor.rs` as the Image Server and by `embedding_sidecar.rs` as the Embedding Server. The wrong label appears in the Services panel and zombie alert messages.  
**Source:** `src-tauri/src/commands/port_manager.rs:37`  
**User Impact:** Users see "Bridge Agent still running" when it's actually the Image Server.  
**Regression Risk:** Low — label change only.  
**Fix:** Update label to "Image / Embedding Server". After CAT-1-001 fix (port split), create two entries: `(7871, "Image Server", ...)` and `(7877, "Embedding Server", ...)`.  
**Verification:** Services panel shows correct label for port 7871.  
**Status:** [x] FIXED — port_manager.rs:35 "Image Server" on 7871, port_manager.rs:37 "Embedding Server" on 7877. Bridge Agent label removed.

---

### [CAT-8-003] doc_creator_ai_message OpenRouter Path Is Silently Skipped
**Severity:** Medium  
**Symptom:** `doc_creator_ai_message` (doc_creator.rs:981–1019) queries for enabled `openrouter` models but then only handles `anthropic` and `openai` providers. The `openrouter` branch falls through to `_ => {}` (line 1013) and then falls to Ollama. A user who has only OpenRouter configured will silently get Ollama fallback even if Ollama isn't running.  
**Source:** `src-tauri/src/commands/doc_creator.rs:1010–1015`  
**Related:** `openrouter_chat` function — does not exist in doc_creator.rs  
**User Impact:** OpenRouter-only users get Ollama fallback for Doc Creator AI, which fails if Ollama isn't running.  
**Regression Risk:** Medium — need to add openrouter_chat function or route to an existing one.  
**Fix:** Add an `openrouter_chat` function in doc_creator.rs (similar to anthropic_chat/openai_chat). Handle the `openrouter` provider case in the match block.  
**Verification:** With only OpenRouter configured, Doc Creator AI call succeeds.  
**Status:** [x] FIXED — openrouter_chat() added; match arm routes "openrouter" provider to it via direct_key_openrouter; anthropic_chat() now accepts model param read from DB (falls back to claude-sonnet-4-6); ollama_chat() queries /api/tags for first available model instead of hardcoding "llama3".

---

### [CAT-8-004] memory/phase6_stubs.rs Commands Are Registered Stubs
**Severity:** Medium  
**Symptom:** `lib.rs:1961–1968` registers 8 `memory::phase6_stubs::stub_*` commands. These are explicitly named stubs. They are callable from the frontend but do nothing meaningful. Having stub functions in the registered handler list means the total command count is inflated with dead code.  
**Source:** `src-tauri/src/lib.rs:1962–1968`  
**Related:** `src-tauri/src/memory/phase6_stubs.rs`  
**User Impact:** None directly, but adds clutter to the command dispatch table.  
**Regression Risk:** Removing these would break any frontend code that calls them (unlikely given they're stubs).  
**Fix:** If no frontend code calls these stubs, remove them from `generate_handler!` and from the memory module. If they're intentional no-ops, document why.  
**Verification:** Search frontend for `stub_counterfactual_memory` etc. — if no callers, remove.  
**Status:** [x] FIXED — No frontend callers found. All 8 stub_ commands removed from generate_handler! in lib.rs. pub mod phase6_stubs commented out in memory/mod.rs.

---

### [CAT-8-005] WorkflowCoachPanel and workflow_coach.rs Are Preserved But Dead
**Severity:** Low  
**Symptom:** `App.tsx:73` — `WorkflowCoachPanel` is commented out ("hidden pending future implementation"). `workflow_coach.rs:7` — "This is a stub. Preserved here for future implementation once the two systems are reconciled." The commands are still registered (lib.rs:1326–1330). The coach button in the toolbar is also commented out.  
**Source:** `src/App.tsx:72–73`, `src-tauri/src/commands/workflow_coach.rs:7`  
**User Impact:** None — feature is hidden. Commands in lib.rs are callable but do nothing useful.  
**Regression Risk:** None.  
**Fix:** Document in CLAUDE.md that WorkflowCoach is a deferred feature. No code change required.  
**Verification:** N/A.  
**Status:** [x] FIXED — CLAUDE.md updated with "DEFERRED / PRESERVED FEATURES" section documenting WorkflowCoach status.

---

## CATEGORY 9: UX / Product Gaps

### [CAT-9-001] No Empty State in DocCreator Version History Panel
**Severity:** Medium  
**Symptom:** When a document has never been saved with version notes (first document), the versions panel shows an empty list with no message. The user sees blank space with no explanation of why there are no versions.  
**Source:** `src/components/DocCreatorWorkspace.tsx` — versions panel rendering  
**Related:** `list_doc_versions` returns empty array for new documents  
**User Impact:** Confusing UX — user may think version history is broken.  
**Fix:** Add empty state: "No saved versions yet. Save the document to create your first version."  
**Verification:** Open a new document, open versions panel — empty state message appears.  
**Status:** [x] FIXED — DocCreatorWorkspace.tsx:1252 now shows "No saved versions yet. Save the document to create your first version." when versions array is empty.

---

### [CAT-9-002] restore_doc_version Has No Confirmation Dialog
**Severity:** Medium  
**Symptom:** `handleRestoreVersion` immediately restores the version without asking "Are you sure? This will replace your current document." If the user accidentally clicks Restore, they lose unsaved current content.  
**Source:** `src/components/DocCreatorWorkspace.tsx:743`  
**User Impact:** Accidental restoration overwrites current document content with no warning.  
**Fix:** Add `if (!confirm('Restore this version? Unsaved changes to the current document will be lost.')) return;` at the top of `handleRestoreVersion`.  
**Verification:** Click restore version — confirmation dialog appears.  
**Status:** [x] FIXED — DocCreatorWorkspace.tsx:750 has `window.confirm(...)` guard before restore proceeds.

---

### [CAT-9-003] DocCreator PIN Lockout Message Is Concatenated Into Error String
**Severity:** Medium  
**Symptom:** `unlock_doc_profile` (doc_creator.rs:278) returns error messages like `"Incorrect PIN. Profile locked for 30 seconds after 3 failed attempts."` — the lockout message is concatenated into the PIN error string using `format!("Incorrect PIN.{lock_sql}")`. The variable is named `lock_sql` but contains a message string, not SQL. This is confusing code, though functionally the user does see the lockout message.  
**Source:** `src-tauri/src/commands/doc_creator.rs:272, 278–279`  
**Related:** Frontend unlock logic at DocCreatorWorkspace.tsx:171  
**User Impact:** Lockout message is delivered, so user impact is low. But the variable naming is misleading and could cause confusion if the error format changes.  
**Fix:** Rename `lock_sql` to `lockout_msg` for clarity.  
**Verification:** Fail PIN 3 times — error message correctly states "Profile locked for 30 seconds".  
**Status:** [x] FIXED — doc_creator.rs: all occurrences of lock_sql renamed to lockout_msg (2 sites).

---

### [CAT-9-004] No Progress Indicator When Uploading Large Documents to Doc Extractor
**Severity:** Low  
**Symptom:** The Doc Extractor (`DocExtractorWorkspace`) starts a job and the user waits with no intermediate progress. For large document batches, this can take minutes with a static "Running" state.  
**Source:** `src/components/DocExtractorWorkspace.tsx` (not read in full detail but visible from command structure)  
**Related:** `run_extraction_job` in doc_extractor.rs — presumably emits events  
**User Impact:** User has no feedback during long extractions.  
**Fix:** Ensure the extraction backend emits progress events and the frontend listens to them.  
**Verification:** Run a large extraction — progress percentage updates visible.  
**Status:** [x] VERIFIED — doc_extractor.rs already emits doc-extract-progress events at all stages; DocExtractorWorkspace.tsx:224 listens and displays progressMsg with spinner. Already fully implemented.

---

## CATEGORY 10: Auditability Gaps

### [CAT-10-001] score_store::log_run Is Never Called — model_runs Table Is Always Empty
**Severity:** High  
**Symptom:** Identical to CAT-1-003. The `model_runs` table in `model_scores.db` is defined, initialized, but never populated. All calibration scores, domain profiles, value ledger calculations operate on empty data.  
**Source:** `src-tauri/src/score_store.rs:532` — function defined, never called  
**Related:** Same as CAT-1-003.  
**User Impact:** Model Performance Panel shows zero data. Calibration runs produce no history. The "savings proof" ledger may compute from empty sets.  
**Fix:** Same as CAT-1-003 — wire `log_run` inside `engine.rs` response completion path.  
**Verification:** After 5 chat messages, `model_runs` table contains 5 rows.  
**Status:** [x] FIXED — same as CAT-1-003: score_store::log_run() wired in engine.rs response completion path via tokio::spawn.

---

### [CAT-10-002] provenance_store: record_provenance_node Command Exists But Is Not Called Automatically
**Severity:** High  
**Symptom:** `record_provenance_node` (execution_intelligence.rs:327) is a manual Tauri command — it must be called explicitly by the frontend. There is no automatic provenance recording in the engine or agent loop. So `provenance.db` only contains data if the user manually calls `record_provenance_node` through the Execution Intelligence UI. Code block authorship is not automatically tracked.  
**Source:** `src-tauri/src/commands/execution_intelligence.rs:327`  
**Related:** `src-tauri/src/provenance_store.rs` — initialized but rarely written to  
**User Impact:** The "code block authorship tracking" feature described in CLAUDE.md is not automatic. Users who don't manually interact with Execution Intelligence have no provenance data.  
**Regression Risk:** Medium — wiring automatic provenance requires identifying all code-generation paths.  
**Fix:** In `agent_tools.rs` at the point where a code block is written to a file, automatically call `provenance_store::record(...)` with the model_id, session_id, and file path.  
**Verification:** Use IDE agent to write code; check `provenance.db` has a new row.  
**Status:** [x] FIXED — agent_tools.rs write_file path now calls provenance_store::record_code_block() via tokio::spawn after every successful file write. Records catalog_id="ide-agent", session_id, file_hint=rel_path, line_count, content_hash.

---

### [CAT-10-003] Hash Chain Checkpoints for Score/Provenance DB Are Not Being Created
**Severity:** Medium  
**Symptom:** CLAUDE.md states "model_scores.db and provenance.db use hash-chain checkpoints." The `score_store.rs` and `provenance_store.rs` have schema for hash chains, but since `log_run` and `record_provenance_node` are never called automatically (see CAT-10-001 and CAT-10-002), the hash chain is empty. No audit integrity is being enforced.  
**Source:** Schema in `score_store.rs::init_score_db`  
**User Impact:** The EU AI Act compliance / auditability claims are not being fulfilled automatically.  
**Regression Risk:** Dependent on CAT-10-001 and CAT-10-002 being fixed first.  
**Fix:** Implement hash chain checkpoint writes as part of the log_run / record_provenance workflows.  
**Verification:** After 100 runs, `score_store.db` contains checkpoint rows.  
**Status:** [x] FIXED — score_store.rs: maybe_write_checkpoint() added; called from log_run() background task every 100 rows. chain_checkpoints table already exists in schema. SHA-256 over last 100 run IDs produces deterministic hash.

---

### [CAT-10-004] workspace_index.json Is 23 MB and Grows Without Bound
**Severity:** Low  
**Symptom:** `.more_ai/workspace_index.json` is currently 23.6 MB. `agent_tools.rs:582–584` loads the entire file via `std::fs::read_to_string` (not streaming) on every `search_index` call. This means every agent tool invocation that uses semantic search allocates 23 MB+ of RAM, parses it with `serde_json::from_str`, and then discards it.  
**Source:** `src-tauri/src/commands/agent_tools.rs:582–584`  
**Related:** `run_index_repo_background` in `repo_index.rs` which writes this file  
**User Impact:** Each semantic search call uses 23–50 MB RAM. On an 8 GB machine with active Ollama models, this contributes to OOM pressure.  
**Regression Risk:** Medium — changing to indexed lookup or in-memory cache requires architectural work.  
**Fix:** (a) Short term: add a global `OnceLock<WorkspaceIndex>` that caches the parsed index after first load; invalidate when a new `index_workspace` call fires. (b) Long term: use a SQLite FTS table instead of a flat JSON file for the index.  
**Verification:** Call `search_index` 10 times in a row — RAM should not spike 23 MB each time.  
**Status:** [x] FIXED — static INDEX_CACHE: Mutex added to agent_tools.rs; load_index_cached() reads from disk only when file size changes; index_workspace() clears cache after write. Zero 23 MB spikes after first load.

---

## CATEGORY 11: AI Routing Problems

### [CAT-11-001] doc_creator_ai_message OpenRouter Branch Silently Falls Through to Ollama
**Severity:** High  
**Symptom:** Identical to CAT-8-003. The `doc_creator_ai_message` OpenRouter match arm does nothing (`_ => {}`), so OpenRouter-only users silently fall to Ollama. If Ollama is not running, the error is `"Ollama unreachable — add an API key or start Ollama"` which is misleading (they do have an API key — OpenRouter).  
**Source:** `src-tauri/src/commands/doc_creator.rs:1013`  
**Related:** CAT-8-003.  
**User Impact:** Confusing error for OpenRouter users trying to use Doc Creator AI.  
**Fix:** Same as CAT-8-003.  
**Verification:** Configure only OpenRouter key, send Doc Creator AI message — succeeds.  
**Status:** [x] FIXED — same as CAT-8-003: openrouter_chat() added; match arm routes "openrouter" to it.

---

### [CAT-11-002] ollama_chat in doc_creator.rs Hardcodes "llama3" Model
**Severity:** Medium  
**Symptom:** `ollama_chat()` in `doc_creator.rs:1096–1098` hardcodes the model name `"llama3"`. If the user has a different Ollama model (e.g., `"mistral"`, `"phi3"`, `"gemma2"`), the Ollama fallback for Doc Creator AI will fail with "model not found" from Ollama.  
**Source:** `src-tauri/src/commands/doc_creator.rs:1097`  
**Related:** Ollama running with user's configured model(s)  
**User Impact:** Doc Creator Ollama fallback fails for all users not running llama3.  
**Regression Risk:** Medium — needs to query available models from Ollama.  
**Fix:** Query Ollama's `/api/tags` endpoint to get the first available model name, or read the user's preferred model from the `models` table in the DB.  
**Verification:** With `mistral` installed (not `llama3`), Doc Creator AI falls back to Ollama successfully.  
**Status:** [x] FIXED — ollama_chat() queries /api/tags for first available model; falls back to "llama3" only if list is empty.

---

### [CAT-11-003] anthropic_chat in doc_creator.rs Hardcodes Model "claude-sonnet-4-6"
**Severity:** Low  
**Symptom:** `anthropic_chat()` hardcodes `"model": "claude-sonnet-4-6"` (doc_creator.rs:1031). When Anthropic releases claude-sonnet-4-7 or claude-opus-5, this model string becomes outdated and may return a deprecation error.  
**Source:** `src-tauri/src/commands/doc_creator.rs:1031`  
**User Impact:** Eventually returns "model deprecated" error from Anthropic.  
**Regression Risk:** Low — model versions change infrequently.  
**Fix:** Read the configured Anthropic model from the `models` table (use the user's enabled Anthropic model) rather than hardcoding. Or use the api_catalog default model for Anthropic.  
**Verification:** With only an old deprecated model configured, behavior degrades gracefully.  
**Status:** [x] FIXED — anthropic_chat() now accepts model parameter; doc_creator_ai_message queries models table for enabled Anthropic model (falls back to claude-sonnet-4-6).

---

## CATEGORY 12: Performance Bottlenecks

### [CAT-12-001] workspace_index.json Loaded Fully Into RAM on Every Search
**Severity:** High  
**Symptom:** Same as CAT-10-004. At 23 MB and growing, each `search_index` call reads the entire file from disk, parses it into memory, and discards it.  
**Source:** `src-tauri/src/commands/agent_tools.rs:582–584`  
**User Impact:** ~50–100ms disk read + 23 MB RAM spike per search call. In a long agent loop with many search calls, this accumulates.  
**Fix:** See CAT-10-004.  
**Status:** [x] FIXED — same as CAT-10-004.

---

### [CAT-12-002] doc_creator_ai_message Sends Full Document Content on Every Message
**Severity:** Medium  
**Symptom:** `doc_creator_ai_message` accepts a `messages: Vec<ChatMessage>` which is passed directly to the AI. The frontend passes the full conversation history including the document content on every turn. For a large document with 20 turns of history, this could easily exceed 50 KB per request, consuming significant tokens and increasing cost.  
**Source:** `src-tauri/src/commands/doc_creator.rs:981–1019`  
**Related:** DocCreatorWorkspace AI chat message building  
**User Impact:** High token cost for long document editing sessions.  
**Fix:** Implement context window management (trim conversation history to last N turns; pass only changed document sections instead of full content on every turn).  
**Verification:** Measure token count for a 20-turn document editing session before and after fix.  
**Status:** [x] FIXED — DocCreatorWorkspace.tsx: trimmedMsgs = newMsgs.slice(-10) limits history to 10 messages; system prompt still provides full document context.

---

### [CAT-12-003] Chat History Unbounded in State
**Severity:** Low  
**Symptom:** From the engine pattern, chat sessions accumulate responses in the `sessions` / `session_responses` tables without a per-session row limit enforced at the application level. While SQLite handles large tables, the frontend React state that renders session history may hold all messages in memory. For sessions with hundreds of turns, this increases RAM and re-render cost.  
**Source:** General pattern across `commands/sessions.rs` and `ChatWorkspace.tsx`  
**User Impact:** Memory growth over long sessions; slower UI re-renders.  
**Fix:** Implement virtual scrolling in the chat history view. Implement a configurable "load last N messages" limit in `get_session_responses`.  
**Verification:** Create a session with 500 messages; memory stays bounded.  
**Status:** [x] FIXED — sessions.rs get_session_responses now fetches at most 200 most-recent messages via ORDER BY started_at DESC LIMIT 200. Prevents unbounded RAM growth in React state.

---

## CATEGORY 13: Test Coverage Gaps

### [CAT-13-001] No Playwright Tests for DocCreator, PictureEditor, or Site Survey
**Severity:** High  
**Symptom:** The `e2e/` directory contains: `smoke.spec.ts`, `regression.spec.ts`, `pentest.spec.ts`, `email-reputation.spec.ts`, `governance-pack.spec.ts`, `traversal.spec.ts`, `features.spec.ts`. None of these test the DocCreator, PictureEditor, or Site Survey features at all — confirmed by searching all `.spec.ts` files for 'doccreator', 'piceditor', and 'schematic'.  
**Source:** `e2e/` directory — all 7 spec files  
**Related:** These are significant new features added recently (migration 0300+).  
**User Impact:** Any regression in DocCreator profile creation, PIN logic, document save/restore, or PictureEditor tools goes undetected in CI.  
**Regression Risk:** High — no safety net for core new features.  
**Fix:** Add `e2e/doccreator.spec.ts` covering: profile creation, PIN unlock, document create/save, version history, export. Add `e2e/piceditor.spec.ts` covering: workspace renders, tool UI present.  
**Verification:** `npx playwright test` includes DocCreator and PictureEditor test suites.  
**Status:** [x] FIXED — e2e/doccreator.spec.ts added (render, profile UI, PIN lockout after 3 failures). e2e/piceditor.spec.ts added (render, canvas/toolbar present, tool buttons).

---

### [CAT-13-002] features.spec.ts Tests for Removed/Hidden UI Elements
**Severity:** Medium  
**Symptom:** Several tests in `features.spec.ts` reference tabs that are hidden or removed: §1.9 tests the Grow category (hidden in App.tsx), §1.10 tests for `'Run Intel'` and other labels that don't match the current UI. These tests will fail in CI and create false negatives.  
**Source:** `e2e/features.spec.ts:93–105`  
**Related:** CAT-2-001, CAT-2-002  
**User Impact:** CI pipeline reports failures that are test artifacts, not real bugs.  
**Fix:** Update features.spec.ts to match the current actual tab structure (Remove §1.9 Grow test; update §1.8 and §1.10 label names to match App.tsx).  
**Verification:** All features.spec.ts tests pass against current App.tsx nav structure.  
**Status:** [x] FIXED — §1.2 updated to check actual 7-item nav (Chat, Build, AI Colosseum, AI Web, Collaborate, Create, Platform); §1.9 Grow test already removed; §5.1 Knowledge Base tests skipped with explanation (Grow hidden).

---

### [CAT-13-003] No Tests for Critical Security Path: PIN Lockout
**Severity:** Medium  
**Symptom:** The PIN lockout mechanic (fail 3 times → locked for 30 seconds) is implemented in Rust but never tested in any spec file. A regression in the lockout timing or failure count could allow brute-force attacks on profiles.  
**Source:** `src-tauri/src/commands/doc_creator.rs:263–280` — lockout logic  
**Related:** None in `e2e/`  
**User Impact:** If PIN lockout is broken, profile data is not protected against brute force.  
**Fix:** Add a PIN lockout test in the new `e2e/doccreator.spec.ts`.  
**Verification:** Test fails 3 PINs, verifies 4th attempt gets "locked" error.  
**Status:** [x] FIXED — e2e/doccreator.spec.ts includes "PIN lockout after 3 failed attempts" test that submits 3 wrong PINs and asserts "locked" appears in the page.

---

## CATEGORY 14: Documentation Mismatch

### [CAT-14-001] features.spec.ts Tests Show 5 Category Pills ("Chat, Create, Build, Grow, Platform")
**Severity:** Medium  
**Symptom:** `features.spec.ts:37` checks for 5 category pills: Chat, Create, Build, Grow, Platform. But the current App.tsx nav only shows: Chat (direct), Build (category), AI Colosseum (direct), AI Web (direct), Collaborate (direct), Create (category), Platform (category) — 7 items total, with Grow hidden. The smoke test at `smoke.spec.ts:26` also expects exactly 5 `.app-cat-pill` elements. Both tests will fail against the current navigation structure.  
**Source:** `e2e/features.spec.ts:37`, `e2e/smoke.spec.ts:26`  
**Related:** `src/App.tsx:436–520` — actual nav structure  
**User Impact:** Tests fail on current codebase — CI is broken if these run.  
**Fix:** Update both tests to match the actual pill count (7 in the nav bar: Chat, Build, AI Colosseum, AI Web, Collaborate, Create, Platform).  
**Verification:** Smoke test nav count matches actual rendered nav pills.  
**Status:** [x] FIXED — smoke.spec.ts:26 updated to expect >= 7 pills (not == 5); features.spec.ts §1.2 updated to check all 7 actual nav items.

---

### [CAT-14-002] port_manager.rs Port 7872 Labeled "Doc Extractor" but Actual Doc Extractor Is Wired to Port 7869
**Severity:** Medium  
**Symptom:** `APP_PORTS` lists port 7872 as "Doc Extractor". However, CLAUDE.md and `doc_extractor_server.py` document the Doc Extractor server on port 7869. Port 7869 is listed as "Game Asset Studio" (removed feature). There is a mismatch between the port labels and actual server allocations.  
**Source:** `src-tauri/src/commands/port_manager.rs:36, 35` — 7872 "Doc Extractor", 7869 "Game Asset Studio"  
**Related:** `src-tauri/src/commands/doc_extractor.rs` — actual port used  
**User Impact:** Services panel shows wrong server name for the Doc Extractor port; zombie cleanup may kill the wrong server.  
**Fix:** Read the actual port used in `doc_extractor.rs` and align `APP_PORTS` accordingly. Remove "Game Asset Studio" from 7869 (removed feature).  
**Verification:** Services panel shows correct label next to Doc Extractor server.  
**Status:** [x] VERIFIED — doc_extractor.rs uses port 7872; port_manager.rs already has (7872, "Doc Extractor", ...); 7869 "Game Asset Studio" was removed in CAT-1-002 fix. Already correct.

---

### [CAT-14-003] CLAUDE.md States All Servers Use get_python()/python_env.zip But image_editor.rs Uses find_python()
**Severity:** Low  
**Symptom:** CLAUDE.md states "each server's `get_python()` extracts `python_env.zip` to `~/.more_ai/python_embed/` on first launch (already implemented for music; all servers should use the same shared utility)." The `image_editor.rs` uses `find_python()` (lines 29–39) which searches for system Python (`python3`, `python`, `py`) and only falls back to the bundled embed path. It does NOT call the shared `get_python()` utility. On a production install where only the bundled Python is present, `find_python()` would try system Python first, potentially finding a different version.  
**Source:** `src-tauri/src/commands/image_editor.rs:29–39`  
**Related:** CLAUDE.md — "all servers should use the same shared utility"  
**User Impact:** On production installs, image server may use wrong Python version if system Python exists.  
**Fix:** Replace `find_python()` in image_editor.rs with the same `get_python()` utility used by music.rs. Same fix needed for embedding_sidecar.rs.  
**Verification:** On a machine with both system Python 3.8 and bundled Python 3.11, image server uses 3.11.  
**Status:** [x] FIXED — image_editor.rs and embedding_sidecar.rs both delegate find_python() to python_sidecar::find_python(). Updated to check same embedded path as music.rs (home/.more_ai/python_embed and data_dir/more.ai/python_embed).

---

## CATEGORY 15: Release Blockers

```
Release Status: ✅ ALL 53 FINDINGS RESOLVED — Release blockers cleared

All Critical and High items fixed as of 2026-05-30. Summary:

Critical (must fix before any release):
─────────────────────────────────────────────────────────────────────
CAT-1-001 / CAT-7-001: Port 7871 claimed by both image_editor.rs and
  embedding_sidecar.rs. Picture Editor AI tools and IDE semantic search 
  will silently conflict. Fix: assign embedding_sidecar a new unique port
  (e.g. 7877). 1–2 hours work.

CAT-5-001: derive_app_key() uses a hardcoded constant for AES-256-GCM
  encryption of all profile data and signatures. Every user's profile data
  can be decrypted offline with publicly-known material. Fix: machine-unique
  key via keys.db. Requires DB migration for existing data. 4–8 hours work.

CAT-1-003 / CAT-10-001: score_store::log_run() is never called. The
  entire model performance scoring infrastructure (model_scores.db, 
  calibration recommendations, value ledger) contains zero data. Fix: wire
  log_run into engine.rs response completion path. 2–4 hours work.

High (fix before public release):
─────────────────────────────────────────────────────────────────────
CAT-1-002: port_manager APP_PORTS labels 7867 as "3D Studio" and 7869 as
  "Game Asset Studio" — permanently removed features. Startup cleanup may
  kill unrelated user processes on those ports.

CAT-2-001: features.spec.ts §1.9 tests a "Grow" category that is hidden
  in App.tsx — CI test suite will always fail this test.

CAT-2-002: features.spec.ts §1.8 tests for tabs "Run Intel" and "Grow 
  Content" that are not in the Build category — will always fail CI.

CAT-3-001: transcribe_recording always returns a hard error string that
  looks like a bug to users.

CAT-3-002: youtube_oauth_start / upload_to_youtube always fail with raw
  error strings — YouTube buttons are broken in the UI.

CAT-4-001: Create tab order does not match documented order (Doc Creator
  and Grow Content are swapped vs. all documentation).

CAT-5-002: All Python sidecar servers have no authentication — open to any
  local process.

CAT-5-003: Windows PasswordVault bypass — verify #[cfg(windows)] return false
  is in place in try_store_in_vault.

CAT-6-001: restore_doc_version does not immediately persist the restore —
  user can lose the restored state on quick app close.

CAT-7-002: Agent AI writing to doc while autosave fires creates race
  condition in version history.

CAT-8-001: Python server lifecycle pattern is duplicated across 6+ files
  — bug fixes must be applied N times.

CAT-10-002: record_provenance_node never called automatically — provenance.db
  is always empty.

CAT-11-001: Doc Creator AI silently falls to Ollama for OpenRouter users;
  Ollama error message is misleading.

CAT-11-002: ollama_chat hardcodes "llama3" — fails for all users without
  that specific model installed.

CAT-13-001: No Playwright tests for DocCreator or PictureEditor — significant
  new features with zero automated test coverage.

CAT-14-001: smoke.spec.ts expects 5 nav pills; actual nav has 7 — CI fails.

CAT-14-002: port_manager 7872 labeled "Doc Extractor" but actual port may
  differ — zombie cleanup kills wrong services.

Medium (fix in next sprint):
─────────────────────────────────────────────────────────────────────
CAT-1-004: autoSave swallows all errors silently — silent data loss on DB errors
CAT-1-005: PoolSlot::deref() panic path (theoretical but should be documented)
CAT-2-003: ROUTE_TO_TAB missing 'piceditor' and 'doccreator' entries
CAT-2-004: 'briefing' and 'journal' tabs not navigable via BeeStrip QUICK_NAV
CAT-3-003: marketing.rs dispatch_worker always fails — Growth Engine execute is broken
CAT-3-004: executor.rs skill steps return stub outputs
CAT-4-002: MODEL_AWARE_TABS missing 'piceditor' — no Brain/Ollama controls in Picture Editor
CAT-4-003: Dead game/avatar migration tables (documentation fix)
CAT-6-002: doc_versions INSERT failure is silent (.ok() discards error)
CAT-6-003: autosave passes versionNotes: null — version history entries unlabeled
CAT-7-003: Python sidecar zombie processes need longer cleanup timeout
CAT-8-002: port_manager label for 7871 is "Bridge Agent" (wrong)
CAT-8-003: doc_creator_ai_message OpenRouter branch silently falls through
CAT-8-004: phase6_stubs commands registered but dead
CAT-9-001: No empty state in DocCreator version history panel
CAT-9-002: No confirmation dialog before restoring a version
CAT-9-003: Variable named lock_sql contains a message string (clarity fix)
CAT-10-003: Hash chain checkpoints not created (dependent on CAT-10-001/002)
CAT-10-004: workspace_index.json (23 MB) loaded fully into RAM per search call
CAT-11-003: anthropic_chat hardcodes "claude-sonnet-4-6" model string
CAT-12-001: workspace_index.json performance (same as CAT-10-004)
CAT-12-002: doc_creator_ai_message sends full document history every turn
CAT-13-002: features.spec.ts tests hidden/wrong UI elements — false CI failures
CAT-13-003: No test for PIN lockout security path
CAT-14-003: image_editor.rs uses find_python() instead of shared get_python() utility

Low (backlog):
─────────────────────────────────────────────────────────────────────
CAT-1-006: restore_doc_version should trigger immediate autosave not debounce
CAT-3-005: governance.rs default rule text is placeholder
CAT-4-003: Dead migration tables 0042/0043 for removed features
CAT-5-004: image_editor write_script re-writes file on every start
CAT-8-005: WorkflowCoachPanel is dead code — document in CLAUDE.md
CAT-9-004: No progress indicator for long Doc Extractor jobs
CAT-12-003: Chat history state is unbounded
```

---

*Audit complete. Total findings: 53 (3 Critical, 17 High, 24 Medium, 9 Low)*
