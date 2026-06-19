# UI Task List

Created: June 19, 2026
Updated: June 19, 2026
Primary target viewport: 1920 x 1080 desktop
Archived source notes: `_archive\UI Audit notes.MD`, `_archive\UI Optimised options.MD`, `_archive\Claudes UI Notes.MD`, `_archive\Codex UI Notes.MD`, `_archive\Dev Notes.MD`

## Locked Decisions

- [ ] Keep `Buy Me a Coffee` in the top-right chrome.
- [ ] Keep `GitHub Sponsors` in the top-right chrome.
- [ ] Keep `Total Savings / Proof` in the top-right chrome.
- [ ] Leave the app status banner as-is on all screens. It is not worth scoping by surface.
- [ ] Do not touch Run Intel / Execution Intelligence. It is hidden from the live Build dropdown and is out of scope.
- [ ] Keep Project Memory unchanged. It is already Chat-scoped in code.
- [ ] Keep nav caret behavior unchanged: Build/Create/Platform have carets; standalone tabs do not.
- [ ] Keep BeeStrip architecture as a draggable/resizable strip. Do not replace it with a floating Bee in this pass.
- [ ] Do not re-add 3D Studio, Game Asset Studio, or Avatar Studio anywhere.

## How To Use This List

- [ ] Work this file from top to bottom in order.
- [ ] Do not start a lower phase until every checkbox in the current phase is complete.
- [ ] Keep each change surgical and tied to a listed task.
- [ ] Preserve unrelated user, Claude, or previous Codex changes.
- [ ] Use `apply_patch` for manual edits.
- [ ] If any `src/i18n/*.json` file is edited, run the AGENTS.md JSON validation before committing.
- [ ] Before running Playwright, dev servers, broad test launchers, or process-control commands, get Doug's explicit approval for the exact command per AGENTS.md.
- [ ] Stop when the final verification phase is complete.

## Definition Of Done

- [ ] The app feels cleaner and more navigable at 1920 x 1080.
- [ ] COE command bar is compact by default and uses a notice row only when active.
- [ ] BeeStrip can shrink to 50px, still defaults to 100px, and the Bee scales cleanly with strip height.
- [ ] Chat never shows a video-generation placeholder while on the Chat surface.
- [ ] Settings > Local LLM uses desktop width better without changing unrelated Settings sections.
- [ ] AI Colosseum uses the locked subtitle and shows game cards immediately in the first viewport.
- [ ] Playbooks no longer shows the `list_playbooks` mock error in audit/e2e captures.
- [ ] No regressions are introduced in navigation, model selection, local setup, Chat, Build, Settings, Colosseum, or Playbooks.

---

## Preflight

### 0.1 Confirm Worktree Safety

- [ ] Check current git status.
- [ ] Identify unrelated modified files and leave them untouched.
- [ ] If a target file already has unrelated edits, preserve them.
- [ ] Do not run destructive git commands.

### 0.2 Confirm Source Of Truth

- [ ] Confirm this `UI Task List.MD` is the active task list.
- [ ] Confirm the five prior UI decision documents are archived under `_archive`.
- [ ] Confirm Run Intel is not in live Build dropdown before continuing.
- [ ] Confirm the 1080p evidence folder still exists if visual comparison will be used: `C:\tmp\moreai-ui-audit-1080p`.

### 0.3 Likely Files

- [ ] Inspect `src/App.tsx`.
- [ ] Inspect `src/App.css`.
- [ ] Inspect `src/components/BeeStrip.tsx`.
- [ ] Inspect `src/components/BeeStrip.css`.
- [ ] Inspect `src/components/TalkToSelector.tsx`.
- [ ] Inspect `src/components/TalkToSelector.css`.
- [ ] Inspect `src/components/ChatWorkspace.tsx`.
- [ ] Inspect `src/components/ChatWorkspace.css`.
- [ ] Inspect `src/components/SettingsWorkspace.tsx`.
- [ ] Inspect `src/components/SettingsWorkspace.css`.
- [ ] Inspect `src/components/ColosseumWorkspace.tsx`.
- [ ] Inspect `src/components/ColosseumWorkspace.css`.
- [ ] Inspect `src/components/PlaybooksWorkspace.tsx`.
- [ ] Inspect `src/components/PlaybooksWorkspace.css`.
- [ ] Inspect `e2e/mock-tauri.ts`.
- [ ] Inspect existing e2e specs before adding new coverage.

---

## Phase 1 - Compact The COE Command Bar

Goal: Reduce top chrome pressure without removing strategic support/proof controls or changing BeeStrip architecture.

### 1.1 Measure Current COE Layout

- [ ] Identify the COE command bar markup in `src/App.tsx`.
- [ ] Identify the COE command bar CSS in `src/App.css`.
- [ ] Record the current default COE command bar height at 1920 x 1080.
- [ ] Record whether inactive notices reserve height even when no meaningful notice is active.
- [ ] Identify these controls and their classes:
  - [ ] Context chip.
  - [ ] COE Brain selector.
  - [ ] DugBee Voice status.
  - [ ] Mode selector.
  - [ ] Speak replies control.
  - [ ] COE input.
  - [ ] Send button.
  - [ ] Stop button.
  - [ ] Turn COE On/Off button.
  - [ ] Info button.
  - [ ] History button.
  - [ ] Notice row.

### 1.2 Implement Single-Row Default

- [ ] Make the default COE command bar a compact single row.
- [ ] Keep the command input visible and usable.
- [ ] Keep `Context`, `COE Brain`, `Mode`, and DugBee voice state readable or accessible by tooltip/title.
- [ ] Convert or style `Speak replies` as a compact live toggle if currently presented like a bulky checkbox.
- [ ] Keep Send/Stop/Turn COE On/Off as immediate-action buttons.
- [ ] Keep Info and History as compact icon buttons with accessible titles.
- [ ] Do not let long model names force the row taller.
- [ ] Use tooltip/title or detail popover for full model names.

### 1.3 Notice Row Behavior

- [ ] Render a second COE notice row only when an actual notice, warning, startup state, audit state, or action-required message is active.
- [ ] Do not reserve notice-row height when there is no active notice.
- [ ] Keep warning/action notices visually stronger than ordinary status.
- [ ] Do not remove the status banner elsewhere in the app. Doug locked it as leave-as-is.

### 1.4 Acceptance Checks

- [ ] COE row is visibly shorter at 1920 x 1080.
- [ ] COE controls do not overlap.
- [ ] Long COE Brain labels do not break layout.
- [ ] DugBee Voice status does not clip without a full-name fallback.
- [ ] COE inactive/active states remain visually distinct.
- [ ] Support buttons and Total Savings/Proof remain unchanged in purpose and location.

---

## Phase 2 - BeeStrip Height And Dynamic Bee Scaling

Goal: Keep the draggable BeeStrip, but allow a much smaller minimum height and scale the Bee to match.

### 2.1 Locate Current Constants

- [ ] Open `src/components/BeeStrip.tsx`.
- [ ] Confirm current constants:
  - [ ] `STRIP_H_MIN`.
  - [ ] `STRIP_H_MAX`.
  - [ ] `STRIP_H_DEFAULT`.
  - [ ] `BEE_SIZE`.
- [ ] Confirm where strip height is read from and written to `localStorage`.
- [ ] Confirm where Bee x/y bounds depend on Bee size.

### 2.2 Apply Locked BeeStrip Decision

- [ ] Change `STRIP_H_MIN` to `50`.
- [ ] Keep `STRIP_H_DEFAULT` at `100`.
- [ ] Replace fixed `BEE_SIZE` behavior with dynamic size based on current strip height:
  - [ ] Bee size equals `Math.round(stripHeight * 0.80)`.
  - [ ] At 50px strip height, Bee renders at about 40px.
  - [ ] At 100px strip height, Bee renders at about 80px.
  - [ ] At 220px strip height, Bee renders at about 176px.
- [ ] Center the Bee vertically within the strip at all supported heights.
- [ ] Update movement/bounds math so roaming, dragging, launching, and floating calculations use the dynamic Bee size.
- [ ] Keep user-resizable strip behavior.
- [ ] Keep persisted strip height behavior.
- [ ] Do not change BeeStrip architecture into a floating-only assistant.

### 2.3 BeeStrip Acceptance Checks

- [ ] Strip can be resized down to 50px.
- [ ] Default strip remains 100px for users without a stored height.
- [ ] Stored user height is still respected and clamped to the new min/max.
- [ ] Bee is visually centered at 50px, 100px, and 220px.
- [ ] Bee does not escape strip bounds at 50px.
- [ ] DugBee ask/input controls remain usable at the default 100px height.
- [ ] Small strip height does not overlap the toolbar or page content.

---

## Phase 3 - Preserve And Clean Right-Chrome Model Labels

Goal: Keep top-right proof/support controls and make active model/voice identity readable or accessible without adding bulk.

### 3.1 Preserve Locked Chrome

- [ ] Confirm `SavingsMeter` remains in `src/App.tsx`.
- [ ] Confirm `Buy Me a Coffee` remains in `src/App.tsx`.
- [ ] Confirm `GitHub Sponsors` remains in `src/App.tsx`.
- [ ] Do not move these controls to About or Settings only.
- [ ] Do not remove their `uiMap.ts` entries.

### 3.2 Improve Talk To Label Handling

- [ ] Inspect collapsed Talk To selector in `src/components/TalkToSelector.tsx`.
- [ ] Inspect relevant styles in `src/components/TalkToSelector.css`.
- [ ] Ensure active entries such as `DugBee Local TTS` and `BitNet Reception Desk` are readable where possible.
- [ ] Add or preserve full-name `title` text for long active labels.
- [ ] Keep dropdown grouping by active/local/API models.
- [ ] Keep status badges such as free, metered, live, direct, and ready readable.
- [ ] Do not increase the right rail height enough to undo COE compaction.

### 3.3 Improve COE Brain / Voice Label Handling

- [ ] Ensure active COE Brain selection has full-name access.
- [ ] Ensure DugBee Voice status has full-name access if clipped.
- [ ] Keep COE Brain and Talk To visually distinct.
- [ ] Avoid nested selector clutter where possible.

### 3.4 Acceptance Checks

- [ ] `DugBee Local TTS` is readable or has a reliable tooltip/title.
- [ ] `BitNet Reception Desk` is readable or has a reliable tooltip/title.
- [ ] Long API model names do not break right-rail layout.
- [ ] Expanded Talk To menu fits at 1920 x 1080.
- [ ] Savings/support controls remain visible and clickable.

---

## Phase 4 - Fix Chat Composer Placeholder State

Goal: Chat owns its placeholder and never shows Video Editor prompt text while on Chat.

### 4.1 Locate Placeholder Sources

- [ ] Find every place that sets or derives the bottom composer placeholder.
- [ ] Identify Chat placeholder source.
- [ ] Identify Video Editor placeholder source.
- [ ] Identify any shared prompt/composer state across Chat/Create surfaces.
- [ ] Identify persisted route or localStorage state that may affect placeholder text.

### 4.2 Make Placeholder Ownership Route-Safe

- [ ] Ensure Chat derives its placeholder from Chat route/state only.
- [ ] Ensure Video Editor derives its placeholder from Video Editor route/state only.
- [ ] Clear or ignore feature-specific placeholder state when active route changes.
- [ ] Do not break draft persistence.
- [ ] Do not erase user-entered text during normal route changes unless the app already intentionally does so.

### 4.3 Add Regression Coverage

- [ ] Add or update an e2e test that visits Create > Video Editor, then Chat.
- [ ] Assert Chat composer placeholder is `Type your message...`.
- [ ] Assert Video Editor still shows its own video prompt placeholder on its own surface.
- [ ] Keep the test narrow and deterministic.

### 4.4 Acceptance Checks

- [ ] Fresh Chat load shows correct Chat placeholder.
- [ ] Chat after Video Editor shows correct Chat placeholder.
- [ ] Chat after Picture Editor shows correct Chat placeholder.
- [ ] Chat after Music shows correct Chat placeholder.
- [ ] Existing Chat send behavior still works.

---

## Phase 5 - Settings > Local LLM Width Fix Only

Goal: Improve Local LLM desktop layout without broadly redesigning Settings.

### 5.1 Scope The Fix

- [ ] Confirm this phase targets Settings > Local LLM only.
- [ ] Do not apply blanket width changes to Governance, Terminal, Language, or other Settings sections.
- [ ] Leave other Settings sections unchanged unless they are directly affected by shared CSS required for Local LLM.

### 5.2 Inspect Local LLM Layout

- [ ] Inspect Local LLM markup in `src/components/SettingsWorkspace.tsx`.
- [ ] Inspect Local LLM styles in `src/components/SettingsWorkspace.css`.
- [ ] Identify why Local LLM content is left-biased or narrow at 1920 x 1080.
- [ ] Identify model setup cards, runtime cards, provider cards, and setup scan/status blocks.

### 5.3 Implement Local LLM Desktop Layout

- [ ] Make Local LLM main content use more available desktop width.
- [ ] Use a responsive grid for setup/runtime/model cards where appropriate.
- [ ] Keep line lengths readable.
- [ ] Keep setup, repair, start, scan, and download actions visible earlier.
- [ ] Keep provider key and advanced details visually secondary.
- [ ] Do not claim bundled model weights or online availability beyond current app logic.

### 5.4 Acceptance Checks

- [ ] Settings > Local LLM uses more than half of available workspace width at 1920 x 1080.
- [ ] Primary setup cards appear earlier without unnecessary scroll.
- [ ] Left Settings nav remains readable.
- [ ] Other Settings sections do not visually regress.
- [ ] No horizontal page scroll appears.

---

## Phase 6 - AI Colosseum Header And Intro Cards

Goal: Make Colosseum more immediately game-focused and show game cards in the first viewport.

### 6.1 Apply Locked Subtitle

- [ ] Locate Colosseum subtitle copy in `src/components/ColosseumWorkspace.tsx` or related i18n source.
- [ ] Replace old technical subtitle with:

```text
Put your AI agents to the test - see which ones think, adapt, and win under real pressure
```

- [ ] Use ASCII hyphen unless the surrounding source already requires a different character.
- [ ] If this touches i18n JSON, run the required AGENTS.md JSON validation before commit.

### 6.2 Convert Intro Cards To Accordion

- [ ] Locate CALIBRATION / SIMULATION / EXECUTION intro cards.
- [ ] Make the three titles always visible.
- [ ] Move full card content into expandable accordion bodies.
- [ ] Default accordion state should allow game cards to appear immediately in the first 1920 x 1080 viewport.
- [ ] Preserve all existing card content.
- [ ] Keep keyboard and screen-reader affordances for expandable sections.
- [ ] Keep accordion styling aligned with the Colosseum visual language.

### 6.3 Preserve Colosseum Controls

- [ ] Keep Arena/Games/Agents/Matches/Analytics/Leaderboard/Settings tabs reachable.
- [ ] Keep Role dropdown.
- [ ] Keep Start Play Mode button.
- [ ] Keep Refresh button.
- [ ] Keep game card Play buttons.
- [ ] Keep Swarm Feed state/control.
- [ ] Keep left and right Colosseum rails unless they overlap game visibility.

### 6.4 Acceptance Checks

- [ ] New subtitle is visible and user-facing.
- [ ] CALIBRATION / SIMULATION / EXECUTION titles remain visible.
- [ ] Accordion bodies expand/collapse correctly.
- [ ] First row of game cards appears immediately at 1920 x 1080.
- [ ] Game cards remain readable.
- [ ] Colosseum controls remain reachable.
- [ ] No nested scrollbars are introduced unnecessarily.

---

## Phase 7 - Clean Playbooks E2E Mock Error

Goal: Automated UI captures should not show backend-harness noise on the Playbooks screen.

### 7.1 Locate Missing Mock

- [ ] Inspect `src/components/PlaybooksWorkspace.tsx` for invoked command names.
- [ ] Confirm `list_playbooks` is invoked.
- [ ] Inspect `e2e/mock-tauri.ts` for existing playbook command mocks.
- [ ] Identify related Playbooks commands that may need stable mock responses.

### 7.2 Add Minimal Mock Coverage

- [ ] Add a deterministic mock response for `list_playbooks`.
- [ ] Return an empty list unless existing test patterns require a representative list.
- [ ] Do not add fake production data outside the e2e mock harness.
- [ ] Ensure Playbooks renders without a bottom mock error banner.

### 7.3 Acceptance Checks

- [ ] Build > Playbooks loads without `mock: unhandled invoke command 'list_playbooks'`.
- [ ] Empty Playbooks state still reads correctly.
- [ ] YAML editor remains visible.
- [ ] Compile and Save controls remain visible.
- [ ] Production Playbooks behavior is unchanged unless required by the mock cleanup.

---

## Phase 8 - Focused Visual And Regression Coverage

Goal: Verify only the screens touched or directly affected by the locked UI work.

### 8.1 Required Automated Or Manual Checks

- [ ] Chat: composer visible and correct placeholder.
- [ ] Chat: Talk To menu opens and active label has full-name access.
- [ ] Build - Write Code: COE compact row does not break IDE layout.
- [ ] Build - Playbooks: no `list_playbooks` mock error banner in e2e capture.
- [ ] Settings > Local LLM: content uses desktop width.
- [ ] AI Colosseum: new subtitle visible and first row of game cards appears immediately.
- [ ] COE Info modal: actions remain visible after COE row changes.
- [ ] About modal: support buttons remain visible.

### 8.2 Screens Explicitly Out Of Scope

- [ ] Run Intel / Execution Intelligence.
- [ ] Project Memory redesign.
- [ ] Status banner scoping.
- [ ] Donation button relocation.
- [ ] Total Savings / Proof removal or relocation.
- [ ] Floating/dockable Bee architecture.
- [ ] Broad Settings redesign outside Local LLM.

### 8.3 Optional Screenshot Capture

- [ ] If Doug approves Playwright capture, use a 1920 x 1080 viewport.
- [ ] Capture only touched/affected screens unless broader evidence is requested.
- [ ] Ensure screenshots do not include mock backend error banners.
- [ ] Compare against `C:\tmp\moreai-ui-audit-1080p` where useful.

### 8.4 Live Tauri Verification

- [ ] Start the live app only after Doug approves the exact command.
- [ ] Verify Chat placeholder in the real desktop app.
- [ ] Verify BeeStrip resize behavior in the real desktop app.
- [ ] Verify Talk To label handling in the real desktop app.
- [ ] Verify Settings > Local LLM in the real desktop app.
- [ ] Verify AI Colosseum in the real desktop app.

---

## Phase 9 - Final Quality Gates

### 9.1 Code Quality

- [ ] Run targeted typecheck/build/lint commands only after Doug approves any command requiring approval under AGENTS.md.
- [ ] Fix TypeScript errors caused by the UI work.
- [ ] Fix CSS issues that cause overlap, clipping, or accidental horizontal scroll.
- [ ] Do not broaden dependency footprint for layout-only fixes.

### 9.2 I18N Safety

- [ ] If no `src/i18n/*.json` files were edited, mark this item complete.
- [ ] If any `src/i18n/*.json` file was edited, run the AGENTS.md JSON parse validation.
- [ ] Fix any smart-quote JSON delimiter issue before commit.
- [ ] Confirm translated labels still fit or have graceful truncation/full-name access.

### 9.3 Final Acceptance

- [ ] COE command bar is compact by default.
- [ ] COE notice row appears only when active.
- [ ] BeeStrip min height is 50px.
- [ ] Bee scales to 80 percent of current strip height.
- [ ] Chat placeholder is route-safe.
- [ ] Settings > Local LLM desktop width is improved.
- [ ] Colosseum subtitle is updated.
- [ ] Colosseum intro cards are accordions and game cards appear immediately.
- [ ] Playbooks mock error is gone from e2e/audit capture.
- [ ] Locked out-of-scope items were not changed.

### 9.4 Stop

- [ ] Update this task list checkboxes to reflect completed work.
- [ ] Note any intentionally deferred issue directly under the relevant phase.
- [ ] Do not add extra cleanup tasks after this point unless required to fix a regression introduced by the UI work.
- [ ] Stop when this final item is complete.
