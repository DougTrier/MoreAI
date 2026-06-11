# 01 Language Wrap Task List

Status: Completed for current Manual/body refresh and screenshot-visible language fixes; legacy broad JSX hardcoded-string debt remains tracked by `npm run audit:jsx-i18n`
Created: 2026-06-10
Last updated: 2026-06-10
Scope: On-board manual, current UI surfaces, all user-facing text, and all 11 supported languages.

## Completion Snapshot - 2026-06-10

- The visible Manual has been reconciled to 71 current chapters in `src/components/ManualWorkspace.tsx`.
- Every `manual_body_*.json` file now contains exactly those 71 visible chapter keys: no missing keys, no extra hidden stale body entries, and no same-as-English body fallback across the 10 non-English body files.
- The Manual body content was refreshed from the current application surface list instead of the older roadmap/manual text. Stale phrases such as old phase labels, old model examples, and old hidden manual-body UI keys are now blocked by `npm run audit:manual`.
- The Chinese Manual issue from the screenshot is fixed: the COE body now renders in Chinese instead of falling back to English.
- Screenshot-visible controls were wrapped/translated: Today's Brief, Go Live, Record, Manual Agent title/greeting shell, and the first-run local-model readiness notice.
- `scripts/refresh_manual_currentness.cjs` is now the repeatable source for rebuilding current Manual bodies and the related visible UI locale keys.
- `npm run audit:manual`, `npm run audit:i18n`, `npm run typecheck`, `npm run lint`, and `npm run test:coe-docs` pass after this pass.

Known remaining language debt:

- `npm run audit:i18n` still reports many same-as-English values across the older UI locale files. These are not missing keys, but they are still translation-quality debt for legacy screens outside this Manual refresh.
- `npm run audit:jsx-i18n` remains the broad report for older hardcoded JSX strings. This pass fixed the screenshot-visible misses and the Manual body system, not every historical literal in the app.

## Supported Languages

- English: `en`
- Spanish: `es`
- French: `fr`
- German: `de`
- Portuguese: `pt`
- Chinese: `zh`
- Japanese: `ja`
- Korean: `ko`
- Arabic: `ar`
- Hindi: `hi`
- Turkish: `tr`

## Current Findings

- The project has 11 UI locale files in `src/i18n`: `en`, `es`, `fr`, `de`, `pt`, `zh`, `ja`, `ko`, `ar`, `hi`, and `tr`.
- The UI locale files currently have matching key counts: 3,452 keys each.
- Matching key counts do not mean the translations are complete. The non-English locale files still contain many English fallback values. Current same-as-English counts, excluding `app.name`: `ar` 1084, `de` 1220, `es` 1135, `fr` 1189, `hi` 1082, `ja` 1090, `ko` 1089, `pt` 1146, `tr` 1103, `zh` 1084.
- The project has 11 manual body files: `manual_body_en.json` plus one body file for each non-English language.
- `manual_body_en.json` has 115 manual body entries. Every non-English manual body file has 114 entries and is missing `coe`.
- `ManualWorkspace.tsx` defines 47 visible manual chapters, but the manual body files contain many more body keys. The chapter list and body key set need to be reconciled so the visible manual matches the current product.
- Several manual chapter titles are still hardcoded in English instead of wrapped with `t(...)`, including `DugBee - Your AI Assistant`, `COE - Cognitive Operating Environment`, `Agent Loop & Conductor Mode`, `AI Colosseum`, `Role Badge Certification`, `Savings Meter & Work Ledger`, `Global Ollama Status Bar`, `Agent Command Policy Engine`, and `P2P Collaboration`.
- `App.tsx` still has current top-nav labels, subtitles, tooltips, and buttons hardcoded in English. Known examples include `Video Editor`, `Picture Editor`, `Doc Creator`, `Folder Watchers`, `AI Colosseum`, `P2P Session`, `Shared Browser`, tab title text, the Camera title, Home Screen title, Brain title, Workflow Preferences title, and support/about titles.
- The Camera button likely feels slow because the click handler calls `capture_app_window` before opening the Save dialog or showing an obvious busy state. The button title is also not language wrapped.
- The screenshot shows an AI Colosseum participant, Nemotron, saying "I'm More AI." That should be treated as an identity prompt bug. A model may say it is running inside More AI, but it should not claim to be More AI. It should identify as its assigned model, provider, or participant role.
- The current manual is behind newer surfaces and commands, especially COE, DugBee, AI Colosseum, P2P Collaborate, AI WebView, Picture Editor, Doc Creator, Catalog, Agents, Project Memory, Savings/Work Ledger, Camera, Workflow Prefs, Brain, Stop Local Server, Local LLM status, Guided Mode, and the current top navigation categories.

## Manual Coverage Gap

Visible UI surfaces from `src/lib/uiMap.ts` that do not have an obvious matching visible chapter in `ManualWorkspace.tsx`:

- `execution`
- `voice`
- `knowledge`
- `translation`
- `ai`
- `metrics`
- `bridge`
- `mcp`
- `agent`
- `apps`
- `adversary`
- `manual`
- `openrouter`
- `webview`
- `p2p`
- `editor`
- `piceditor`
- `doccreator`
- `agents`
- `catalog`
- `journal`
- `briefing`
- `webagent`

Some of these are partially covered by older chapter names, but each must be reviewed and either mapped intentionally or given a current manual chapter.

## Workstream 1 - Build the Audit Baseline

- Create `scripts/audit_i18n_coverage.cjs`.
- Report missing, extra, and same-as-English keys for every locale compared to `en.json`.
- Allow branded terms to remain unchanged: More AI, Trier OS, DugBee, COE, OpenRouter, Ollama, API, AI, MCP, model names, provider names, file extensions, and command names.
- Create `scripts/audit_manual_coverage.cjs`.
- Compare `ManualWorkspace.tsx` chapter ids against `manual_body_*.json`.
- Compare `ManualWorkspace.tsx` chapter ids against `src/lib/uiMap.ts` surface ids.
- Report manual body entries that are not visible in the manual and visible chapters with missing body content.
- Create `scripts/audit_jsx_i18n_literals.cjs`.
- Scan `.tsx` files for obvious hardcoded `title`, `aria-label`, `placeholder`, button text, headings, empty states, table headers, modal titles, and toast/status strings.
- Add npm scripts for the audits so they can be run before release.

Acceptance:

- Audit scripts run without crashing.
- Audit output is deterministic and usable as a checklist.
- Known intentional brand terms do not create noisy failures.

## Workstream 2 - Update the English Manual First

- Rewrite `manual_body_en.json` so it reflects the current build, not the older build.
- Add or update manual entries for COE, DugBee, Chat, AI WebView, AI Colosseum, P2P Collaborate, IDE, Brain, Workflow Prefs, Camera, Local Server controls, Guided Mode, Project Memory, Savings Proof, Work Ledger, Catalog, Agents/API connections, OpenRouter, MCP, Bridge Agent, Picture Editor, Doc Creator, Doc Extractor, Email Reputation, Music, Voice, Translation, Knowledge, Scheduler, Multi-App Pipeline, Folder Watchers, Playbooks, Growth, Journal, Briefing, Web Agent, Metrics, Settings, and Troubleshooting.
- Keep manual sections task-oriented. Each section should explain what the surface does, when to use it, where to find it, important buttons, privacy/local-first behavior, and recovery steps.
- Update `ManualWorkspace.tsx` chapter list to match the current product.
- Wrap every manual chapter title with `t(...)`.
- Add missing `manual.*` title keys for all chapters to all 11 UI locale files.
- Confirm the non-English manual bodies include the missing `coe` entry.

Acceptance:

- English manual has no stale feature descriptions.
- Every visible manual chapter has body content.
- Every manual body key is visible or intentionally marked as hidden/reference-only.
- `manual_body_en.json` and all non-English manual bodies have identical key sets.

## Workstream 3 - Localize Manual Bodies for All 11 Languages

- Translate every manual body section into the 10 non-English languages.
- Preserve brand and product terms consistently: More AI, Trier OS, DugBee, COE, OpenRouter, Ollama, MCP, API, AI, WebView, Tauri, Playwright, provider names, and model names.
- Preserve HTML structure in manual body entries.
- Verify right-to-left layout for Arabic in the Manual view.
- Verify long strings wrap correctly in German, Portuguese, Hindi, Turkish, Korean, Japanese, Chinese, Arabic, Spanish, and French.
- Avoid leaving English fallback sections in non-English manual body files unless the section is explicitly marked as untranslated in the audit.

Acceptance:

- All 11 manual body files have identical keys.
- No non-English manual body file is missing `coe`.
- Manual search works for each language.
- Manual content does not overflow the viewport or buttons.

## Workstream 4 - Wrap Current UI Text

- Audit and wrap top navigation categories, tab labels, tab subtitles, and tab `title` attributes in `App.tsx`.
- Wrap global buttons and tooltips: Today's Brief, Guided Mode, Workflow Prefs, Go Live, Record, Camera, Tell it what you want, Home Screen, Brain, Stop Local Server, Refresh/Restart controls, About, language selector, Manual, and support buttons.
- Audit recently added workspaces and controls: AI Colosseum, P2P Collaborate, AI WebView, Picture Editor, Doc Creator, Catalog, Agents, Project Memory, Savings Proof, Work Ledger, COE Brain, Talk To, Local LLM status, DugBee local TTS, and Swarms.
- Wrap modal text, headings, empty states, status banners, toasts, confirm dialogs, labels, placeholders, table headers, menu items, option labels, and error messages.
- Do not wrap model names, provider names, file paths, command names, code snippets, IDs, or user-generated content.

Acceptance:

- All user-facing UI text in newly added pages and buttons is either wrapped or explicitly documented as non-translatable.
- `en.json` contains every new key with the correct English source string.
- All 10 non-English UI locale files contain the same keys.
- The same-as-English counts go down materially for non-brand UI strings.

## Workstream 5 - Onboarding and Help Refresh

- Update `OnboardingWorkspace.tsx`, `IntelligentOnboardingModal.tsx`, and `HelpModal.tsx` to match the current build.
- Replace stale onboarding copy with current flows: local model readiness, COE, DugBee, AI WebView, AI Colosseum, P2P, IDE, Catalog, Agents/API setup, and local-first privacy.
- Confirm onboarding keys are translated across all 11 languages. Current `onboard.*` values are still English in many non-English files.
- Check first-run and returning-user flows in every language.

Acceptance:

- Onboarding explains the current product accurately.
- Onboarding text wraps cleanly in all supported languages.
- No visible onboarding button or title remains hardcoded in English outside `en`.

## Workstream 6 - Camera Button Performance and Localization

- Wrap the Camera button `title` in `App.tsx`.
- Add a visible immediate busy/disabled state after click.
- Consider opening the Save dialog before running `capture_app_window`, or show a temporary status while the capture happens.
- Measure click-to-feedback time and click-to-file-saved time before and after the fix.
- Add a user-visible error path if capture fails.

Acceptance:

- Camera click gives visible feedback in under 250 ms.
- Capture/save success and failure states are clear.
- Camera title/status/error text is wrapped for all 11 languages.

## Workstream 7 - Model Identity Guard

- Strengthen chat, COE, Swarm, and AI Colosseum prompt rules so models distinguish between themselves and the host app.
- Required behavior: if asked who they are, models should say they are the selected model, provider, participant, or role speaking inside More AI by Trier OS.
- Prohibited behavior: a model should not say "I am More AI" unless it is explicitly representing the application shell, not a model participant.
- Add a lightweight contract test that checks generated system prompts contain identity guidance.
- Add an AI Colosseum introduction regression test or fixture so participant introductions do not instruct models to claim the More AI identity.

Acceptance:

- Nemotron, Gemini, OpenAI, OpenRouter, DeepSeek, local Ollama, and peer participants are prompted to identify as themselves.
- "I run inside More AI" remains allowed.
- "I am More AI" is not encouraged by system prompts for model participants.

## Workstream 8 - Language QA Pass

- Run the i18n audit scripts.
- Run typecheck, lint, build, and the focused UI contract tests.
- Run a Playwright pass that switches through all 11 languages and visits the main top-level surfaces.
- Check for overflow, clipped labels, unwrapped buttons, untranslated obvious English, broken RTL layout in Arabic, and modals that exceed the viewport.
- Use screenshots for at least English, German, Arabic, Japanese, Hindi, and Portuguese because they tend to expose different wrapping and layout problems.

Acceptance:

- No missing locale keys.
- No manual body key mismatch.
- No obvious unwrapped text in newly added surfaces.
- Manual opens and searches in all 11 languages.
- Major flows still pass after language wrapping.

## First Implementation Order

1. Add audit scripts and npm commands.
2. Fix manual body key mismatch by adding `coe` to all non-English manual bodies.
3. Update English manual content and visible chapter list.
4. Wrap manual chapter titles and missing top-nav strings.
5. Wrap current global controls, including Camera, Brain, Home Screen, Workflow Prefs, Colosseum, P2P, and AI WebView.
6. Add translations for all new keys in the 10 non-English locale files.
7. Translate refreshed manual bodies.
8. Fix camera feedback/performance.
9. Add model identity guard and regression test.
10. Run full language QA and Playwright traversal.

## Notes

- Do not rely on key-count parity alone. The current locale files already have equal key counts while many values are still English.
- Do not machine-translate code, commands, IDs, model names, provider names, file names, or brand terms.
- Treat the manual as a product surface, not just documentation. Every button and page described in the manual should match the actual current UI.
- Future implementation should commit in small batches: audit scripts, manual structure, English manual refresh, UI wrapping, translations, camera/identity fixes, then final QA.
