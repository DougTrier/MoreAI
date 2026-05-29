# 01 Human Testing

Features that have been code-audited and confirmed fully wired but have NOT yet been tested by a real human in the running app.
Each item needs a real end-to-end test before it can be marked production-ready.

---

## How to mark complete
When you test an item:
- ✅ = works as expected — mark `[x]` and note any observations
- ⚠️ = works but needs a tweak — mark `[~]` and describe what needs fixing
- ❌ = broken — mark `[ ]` and describe what failed so it can be tasked

---

## GROW CONTENT — Growth Engine (Phase 13)

All four pipelines require a model to be selected and configured (local Ollama or API key).

- [ ] **GT-1** SEO Content Pipeline
  - Steps: topic → keyword clusters → full article → SEO optimization → quality score → export package
  - Test: enter a topic, select a model, run the full pipeline, confirm each step completes and export folder opens
  - Check: does the export folder open in Explorer? Are all files present (article, meta, keywords)?

- [ ] **GT-2** Content Repurposing Pipeline
  - Steps: paste source content → select formats → repurpose → quality score → export
  - Test: paste any article or transcript, select all 5 formats (LinkedIn, Twitter, email, YouTube, article), run
  - Check: do all 5 format outputs appear in the results? Does export work?

- [ ] **GT-3** Video SEO Optimizer Pipeline
  - Steps: video topic/transcript → keyword research → SEO optimize → title variants → quality score → export
  - Test: paste a video transcript or topic description, run, confirm 3 title variants are generated
  - Check: are YouTube description and chapter template in the export?

- [ ] **GT-4** Newsletter Generator Pipeline
  - Steps: niche + audience → keyword brief → newsletter → variants → quality score → export
  - Test: enter a newsletter niche and subscriber profile, run full pipeline
  - Check: does the output include subject line variants and a segmented newsletter body?

- [ ] **GT-5** Export Package
  - After any pipeline completes, confirm "Open Export Folder" button opens Windows Explorer at the correct path
  - Confirm `manifest.json` is present in the export folder
  - Confirm sub-folders (copy/, seo/, transcript/) are created correctly

- [ ] **GT-6** Run History tab
  - Run at least one pipeline, then switch to the History tab
  - Confirm the run appears with correct status, pipeline name, and timestamp
  - Confirm clicking a history entry shows the outputs

---

## GO LIVE — Streaming (Phase P2P/Streaming)

Requires a real YouTube, Twitch, or Kick account with a stream key.

- [ ] **SL-1** Save a stream key
  - Go to Settings → P2P Streaming, enter platform name and stream key, click Save Key
  - Confirm platform appears in the configured list

- [ ] **SL-2** Go Live to YouTube/Twitch/Kick
  - Click Go Live in the toolbar, select the configured platform, click Go Live
  - Confirm the toolbar switches to LIVE state with timer and platform name
  - Confirm the stream actually appears on the platform

- [ ] **SL-3** Mute / Unmute mic during stream
  - While live, click the mic button — confirm mute indicator changes
  - Confirm audio drops on the receiving platform side

- [ ] **SL-4** End stream
  - Click End Stream — confirm toolbar returns to Go Live state
  - Confirm stream ends on the platform side

---

## RECORD — Session Recording

- [ ] **REC-1** Record and save
  - Click Record, choose a save location via file dialog, confirm recording starts (REC indicator + timer)
  - Stop recording, confirm MP4 file exists at the chosen path and is playable

---

## MULTI-APP PIPELINE (Build dropdown)

⚠️ **Not ready for human testing yet** — execution bridge missing (see 11-A-9-FIX in tasklist).

The pipeline definition UI, preflight plan, and run tracking all work. But once you approve a run, nothing actually executes. This section should be tested after 11-A-9-FIX is built.

- [ ] **MAP-1** Create a pipeline definition
  - Open Build → Multi-App Pipeline, click New Pipeline, add 2+ steps with different workers, save
  - Confirm pipeline appears in the list with correct step count

- [ ] **MAP-2** Preflight plan
  - Select a pipeline, click Run — confirm the preflight plan appears showing all steps, estimated time, and governance status
  - Confirm a blocked step (unauthorized external app) shows a clear block reason

- [ ] **MAP-3** Full pipeline execution *(blocked until 11-A-9-FIX is complete)*
  - Approve a run — confirm each step executes in dependency order
  - Confirm step status updates in real time (pending → running → success)
  - Confirm lineage hash appears on the completed run

- [ ] **MAP-4** Cancel a run
  - Start a run, cancel before completion — confirm status shows "cancelled" and no further steps execute

---

## FOLDER WATCHERS (Build dropdown)

The watcher fires correctly. The full loop (file drop → pipeline runs → output appears) needs human validation with a real pipeline.

- [ ] **FW-1** Create a folder watcher
  - Open Build → Folder Watchers, click Add, enter a name, inbox path, output path, and a valid pipeline ID
  - Confirm the watcher appears in the list with toggle enabled

- [ ] **FW-2** File drop triggers pipeline
  - Drop any file into the configured inbox folder
  - Confirm the activity log shows "File dropped" and "Pipeline run started"
  - Confirm the pipeline actually runs (check Content Pipeline run history)
  - Confirm output appears in the output folder

- [ ] **FW-3** Toggle watcher off and back on
  - Toggle a watcher off — confirm the toggle shows disabled
  - Drop a file — confirm the pipeline does NOT trigger
  - Toggle back on — drop a file — confirm it triggers again

- [ ] **FW-4** Remove a watcher
  - Click Remove on a watcher — confirm it disappears from the list
  - Drop a file into the old inbox — confirm nothing triggers

- [ ] **FW-5** Log persistence
  - After running FW-2, close and reopen the app
  - Confirm the activity log entries from the previous session are still visible

---

## SYNTHESIZE — Chat Consensus (consensus.rs)

The backend is fully real (`synthesize_responses`): fetches actual session responses, calls a live LLM, computes confidence score via Jaccard word overlap + agreement ratio, caches result 24hrs, persists to `session_consensus`. Needs a real swarm run to generate multiple responses before Synthesize can be tested.

- [ ] **SYN-1** Synthesize real swarm responses
  - Start a Chat session with 2+ models active
  - Send a prompt and wait for all model responses
  - Click Synthesize — confirm the consensus panel appears with a unified answer, confidence score, and per-model attribution
  - Run the same prompt again — confirm the cached result loads instantly (no second LLM call)

- [ ] **SYN-2** Synthesize with mismatched responses
  - Use 3+ models on a controversial prompt (e.g., "Is X better than Y?") where models disagree
  - Confirm the confidence score is visibly lower than when models agree
  - Confirm attribution correctly identifies which model contributed which key points

---

*Created: 2026-05-28*
*Owner: Doug Trier / Trier OS*
