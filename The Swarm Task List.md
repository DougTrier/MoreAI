# The Swarm Task List
## More AI by Trier OS — Easy Button, Auto-Swarm & BitNet Integration
### Master Implementation Task List

---

> **AGENT INSTRUCTION — READ THIS FIRST, EVERY SESSION**
>
> This is the authoritative task list for the Easy Button, Auto-Swarm, and BitNet integration.
> Before touching any task, file, or line of code you MUST:
>
> 1. Read `governance/MoreAI Governance.md` in full
> 2. Output the full **AI Task Gate acknowledgement block** from that file
> 3. Find the first unchecked `[ ]` item in this list and work ONLY that item
> 4. Mark it `[x]` before moving to the next
>
> **No skipping. No batching. No shortcuts. One task → one checkbox → next task.**
> Governance re-reads are marked with 🔴 READ GOVERNANCE — these are mandatory stops, not suggestions.
> i18n validation runs are marked with 🌐 VALIDATE i18n — run the validation command before continuing.

---

## Design Reference

- Roadmap: `EasyButton Roadmap.md` (project root)
- Concept art: `src/assets/easybutton/easy_swarm_concept.png` (local bee+house)
- Concept art: `src/assets/easybutton/swarm_globe_concept.png` (full swarm bee+globe)
- Governance: `governance/MoreAI Governance.md`
- Design tokens: See Governance → Design System section

## i18n Validation Command

Run after **every** edit to any `src/i18n/*.json` file:

```powershell
Get-ChildItem "src/i18n/*.json" | ForEach-Object {
    node -e "try{JSON.parse(require('fs').readFileSync('$($_.FullName.Replace('\','/'))', 'utf8'));console.log('OK: $($_.Name)')}catch(e){console.log('ERR: $($_.Name): '+e.message)}"
}
```

All 11 files must return OK before continuing. Any ERR is a hard stop — fix before proceeding.

## Languages (All 11 Required)

`en` `es` `fr` `de` `zh` `pt` `ja` `ko` `ar` `hi` `tr`

---

---

# PHASE 0 — Pre-Flight & Foundation

---

## 🔴 READ GOVERNANCE — Phase 0 Start

```
[ ] 0.0  Re-read governance/MoreAI Governance.md in full.
         Output the complete AI Task Gate acknowledgement block.
         Confirm all AI-1 through AI-22 invariants.
         Do not proceed until acknowledgement is output.
```

---

## 0.1 — Database Migration: system_profiles

```
[ ] 0.1.1  Create migration file: src-tauri/migrations/NNN_system_profiles.sql
           (NNN = next available number in sequence — check existing migrations first)

           Schema:
           CREATE TABLE IF NOT EXISTS system_profiles (
               id              INTEGER PRIMARY KEY AUTOINCREMENT,
               vram_total_mb   INTEGER NOT NULL DEFAULT 0,
               vram_available_mb INTEGER NOT NULL DEFAULT 0,
               ram_total_mb    INTEGER NOT NULL DEFAULT 0,
               cpu_cores       INTEGER NOT NULL DEFAULT 0,
               disk_free_gb    INTEGER NOT NULL DEFAULT 0,
               has_gpu         INTEGER NOT NULL DEFAULT 0,
               gpu_name        TEXT,
               scanned_at      TEXT NOT NULL
           );

           File header required. Never modify this file after applying.

[ ] 0.1.2  Verify migration runs cleanly: cargo sqlx migrate run (dev DB).
           Confirm table exists. Confirm no existing migrations were modified.
```

---

## 0.2 — Database Migration: swarm_configurations

```
[ ] 0.2.1  Create migration file: src-tauri/migrations/NNN_swarm_configurations.sql

           Schema:
           CREATE TABLE IF NOT EXISTS swarm_configurations (
               id              TEXT PRIMARY KEY,
               mode            TEXT NOT NULL,  -- 'local' | 'full'
               intent          TEXT NOT NULL,  -- 'code' | 'writing' | 'general'
               gpu_lanes       TEXT NOT NULL,  -- JSON array of model tags
               ram_lanes       TEXT NOT NULL,  -- JSON array of BitNet model tags
               api_lanes       TEXT NOT NULL,  -- JSON array of model registry IDs
               vram_budget_mb  INTEGER NOT NULL,
               ram_budget_mb   INTEGER NOT NULL,
               created_at      TEXT NOT NULL,
               last_used_at    TEXT
           );

           File header required. Never modify after applying.

[ ] 0.2.2  Verify migration runs cleanly.
           Confirm both tables exist with correct schemas.
```

---

## 0.3 — model_registry.json (BitNet + Quant Catalog)

```
[ ] 0.3.1  Create: src-tauri/resources/model_registry.json
           This is the bundled catalog of recommended models per intent.
           It is NOT the Model Registry (that is the SQLite models table).
           This file drives Easy Button model selection only.

           Structure:

           {
             "version": "1.0.7",
             "quant_vram_mb": {
               "q4_K_M": {
                 "7b":  4500,
                 "8b":  5000,
                 "13b": 7800,
                 "14b": 8500,
                 "32b": 19000,
                 "70b": 40000
               },
               "q5_K_M": {
                 "7b":  5200,
                 "8b":  5800,
                 "13b": 9000,
                 "14b": 9800,
                 "32b": 22000
               },
               "q6_K": {
                 "7b":  6000,
                 "8b":  6700,
                 "13b": 10500,
                 "14b": 11200,
                 "32b": 25000
               },
               "q8_0": {
                 "7b":  7700,
                 "8b":  8600,
                 "13b": 13500,
                 "14b": 14800
               }
             },
             "bitnet_ram_mb": {
               "2b":   1200,
               "3b":   1800,
               "7b":   3500,
               "30b":  15000,
               "70b":  35000,
               "100b": 50000
             },
             "intents": {
               "code": {
                 "gpu_candidates": [
                   "qwen2.5-coder:32b-instruct-q6_K",
                   "qwen2.5-coder:32b-instruct-q5_K_M",
                   "qwen2.5-coder:14b-instruct-q6_K",
                   "qwen2.5-coder:14b-instruct-q5_K_M",
                   "qwen2.5-coder:7b-instruct-q6_K",
                   "deepseek-coder-v2:16b-lite-instruct-q5_K_M",
                   "deepseek-coder-v2:16b-lite-instruct-q4_K_M"
                 ],
                 "bitnet_candidates": [
                   "qwen2.5-coder:72b-instruct-q4_K_M",
                   "llama3.1:70b-instruct-q4_K_M",
                   "llama3.1:8b-instruct-q4_K_M"
                 ]
               },
               "writing": {
                 "gpu_candidates": [
                   "llama3.1:70b-instruct-q4_K_M",
                   "llama3.1:8b-instruct-q6_K",
                   "mistral:7b-instruct-q6_K",
                   "mistral:7b-instruct-q5_K_M"
                 ],
                 "bitnet_candidates": [
                   "llama3.1:70b-instruct-q4_K_M",
                   "mistral:7b-instruct-q4_K_M"
                 ]
               },
               "general": {
                 "gpu_candidates": [
                   "qwen2.5:14b-instruct-q6_K",
                   "qwen2.5:14b-instruct-q5_K_M",
                   "llama3.1:8b-instruct-q6_K",
                   "llama3.1:8b-instruct-q5_K_M",
                   "qwen2.5:7b-instruct-q6_K"
                 ],
                 "bitnet_candidates": [
                   "llama3.1:70b-instruct-q4_K_M",
                   "qwen2.5:72b-instruct-q4_K_M",
                   "llama3.1:8b-instruct-q4_K_M"
                 ]
               }
             }
           }

[ ] 0.3.2  Add model_registry.json to tauri.conf.json bundle resources so it
           ships in the installer. Verify it is NOT added to the temp build config
           (only the main tauri.conf.json resources block).

[ ] 0.3.3  Add Rust utility to read model_registry.json from the bundled resources
           path at runtime using app_handle.path().resource_dir().
           Never hardcode the path. Follow Database Pattern from Governance.
```

---

## 🔴 READ GOVERNANCE — Before Gate 1

```
[ ] 0.4  Re-read governance/MoreAI Governance.md in full before proceeding to Gate 1.
         Output the AI Task Gate acknowledgement block.
         Confirm AI-13 (local-first) and AI-22 (no terminal) are understood.
```

---

---

# GATE 1 — Hardware Scan

---

## 1.1 — Rust: SystemProfile Struct & scan_hardware Command

```
[ ] 1.1.1  Create: src-tauri/src/hardware_scan.rs
           File header required (Rust format from Governance).

           Implement:
           - SystemProfile struct (matches migration schema)
           - scan_hardware() async fn that reads:
               * GPU VRAM total and available via sysinfo (graceful if no GPU)
               * System RAM total
               * CPU logical core count
               * Disk free space on the app data drive
               * GPU name string (empty string if no GPU — never panic)
           - Persist result to system_profiles table via sqlx
           - Return SystemProfile as JSON-serializable struct

           Rules:
           - Never panic on missing GPU — treat as vram = 0, has_gpu = false
           - sysinfo crate is already in Cargo.toml — do not add new deps
           - All DB writes use the existing AppState pool, not a new connection

[ ] 1.1.2  Register scan_hardware as a Tauri command in src-tauri/src/lib.rs.
           Follow the exact command registration pattern from Governance.
           Run: cargo build (debug) — zero warnings required.
           Fix any warnings with cargo fix before proceeding.

[ ] 1.1.3  Verify: invoke scan_hardware from Tauri devtools console.
           Confirm SystemProfile is returned with correct values.
           Confirm row written to system_profiles table.
```

---

## 1.2 — Frontend: useScanHardware Hook

```
[ ] 1.2.1  Create: src/hooks/useScanHardware.ts
           File header required (TypeScript format from Governance).

           Exports:
           - useScanHardware() hook
           - Returns: { profile: SystemProfile | null, scanning: boolean, error: string | null, rescan: () => void }
           - Calls scan_hardware Tauri command on mount if no cached profile
           - Exposes rescan() to force a fresh read

           Rules:
           - No provider logic in React (AI-1)
           - No polling (AI-2) — single invoke only
           - SystemProfile type must match Rust struct exactly

[ ] 1.2.2  Run: npm run build — zero TypeScript errors.
           Fix any type errors before continuing.
```

---

---

# GATE 2 — Headroom Calculation

---

## 🔴 READ GOVERNANCE — Gate 2 Start

```
[ ] 2.0  Re-read governance/MoreAI Governance.md in full before any Gate 2 work.
         Output the AI Task Gate acknowledgement block.
         Pay particular attention to AI-21 (Resource governors outrank swarm schedulers).
```

---

## 2.1 — Rust: Headroom Calculator

```
[ ] 2.1.1  Create: src-tauri/src/swarm_headroom.rs
           File header required.

           Constants (fixed, not user-configurable):
           - VRAM_RESERVE_MB: u32 = 2048        // 2 GB OS + display reserve
           - RAM_RESERVE_MB: u64 = 8192          // 8 GB OS + apps reserve
           - CPU_RESERVE_CORES: u32 = 2          // leave 2 cores free

           Implement SwarmHeadroom struct:
           - usable_vram_mb: u32
           - usable_ram_mb: u64
           - usable_cpu_cores: u32
           - gpu_model_slots: Vec<String>    // ordered list of model tags that fit
           - ram_model_slots: Vec<String>    // ordered list of BitNet tags that fit
           - has_gpu: bool

           Implement calculate_headroom(profile: &SystemProfile, registry: &ModelRegistry,
                                        intent: &str) -> SwarmHeadroom
           - Reads quant_vram_mb from model_registry.json
           - Iterates gpu_candidates for the intent in order (best first)
           - Adds a model to gpu_model_slots if it fits in remaining usable_vram
           - Iterates bitnet_candidates for the intent
           - Adds BitNet models to ram_model_slots if they fit in usable_ram
           - Never exceeds budget for either pool

[ ] 2.1.2  Register calculate_headroom as a Tauri command.
           Input: intent string ("code" | "writing" | "general")
           Output: SwarmHeadroom as serialized JSON

           cargo build — zero warnings. Fix before proceeding.

[ ] 2.1.3  Unit test (in-process, no UI needed):
           Create src-tauri/src/swarm_headroom_test.rs or inline #[cfg(test)] module.
           Test cases:
           - High VRAM (16384 MB), High RAM (98304 MB): expect 2 GPU slots + 2 BitNet slots
           - Mid VRAM (8192 MB), Mid RAM (32768 MB): expect 1-2 GPU slots + 1 BitNet slot
           - No GPU (vram = 0): expect 0 GPU slots, 1+ BitNet slots from RAM
           - Low RAM (8192 MB = exactly reserve): expect 0 BitNet slots, no panic
           Run: cargo test — all pass before continuing.
```

---

---

# GATE 3 — The Two-Button UI

---

## 🔴 READ GOVERNANCE — Gate 3 Start

```
[ ] 3.0  Re-read governance/MoreAI Governance.md in full before any Gate 3 work.
         Output the AI Task Gate acknowledgement block.
         Confirm design token usage (no raw color values — use CSS vars from Governance).
         Confirm AI-22: no terminal instructions anywhere in UI copy.
```

---

## 3.1 — SVG Icons

```
[ ] 3.1.1  Create: src/assets/easybutton/EasySwarmIcon.tsx
           File header required.
           24×24 viewBox SVG React component.
           Visual: stylized bee silhouette sitting on a house roofline.
           - House: roof triangle + rectangular body, stroke-only, no fill
           - Bee: oval body + 2 wing shapes, amber fill (#f59e0b), black stripes
           - Circle border: #CC0000, 2px stroke
           - Adapts to currentColor for strokes where appropriate
           Reference: src/assets/easybutton/easy_swarm_concept.png

[ ] 3.1.2  Create: src/assets/easybutton/FullSwarmIcon.tsx
           File header required.
           24×24 viewBox SVG React component.
           Visual: stylized bee sitting on top of a globe, inside a shield boundary.
           - Globe: circle + 2 latitude arcs + 1 longitude arc, stroke-only
           - Bee: same as above
           - Shield outline: accent blue (#5b6ef5)
           Reference: src/assets/easybutton/swarm_globe_concept.png

[ ] 3.1.3  Visual check: render both icons at 36px and 16px in a dev build.
           Confirm legible at both sizes. Adjust path detail if muddy at 16px.
```

---

## 3.2 — i18n Keys: All Easy Button Text

```
[ ] 3.2.1  🔴 READ GOVERNANCE before touching any i18n file.
           Output acknowledgement block.

[ ] 3.2.2  Add the following keys to ALL 11 language files using the safe
           PowerShell index-insertion method (NEVER the Edit tool for zh.json).
           Translate each value accurately for each language:

           "easyswarm.local.tooltip": "Easy Swarm — automatically builds the best local AI team for your hardware. Private, free, no internet needed.",
           "easyswarm.local.activating": "Activating local swarm...",
           "easyswarm.local.active": "Local Swarm active",
           "easyswarm.local.stopped": "Local Swarm stopped",
           "easyswarm.full.tooltip": "Full Swarm — your local AI team plus your online providers working together.",
           "easyswarm.full.activating": "Activating full swarm...",
           "easyswarm.full.active": "Full Swarm active",
           "easyswarm.full.stopped": "Full Swarm stopped",
           "easyswarm.intent.title": "What are you working on?",
           "easyswarm.intent.code": "Code / App Development",
           "easyswarm.intent.writing": "Writing / Creative",
           "easyswarm.intent.general": "General (let the app decide)",
           "easyswarm.intent.go": "Go",
           "easyswarm.api.title": "Full Swarm — Choose your sources",
           "easyswarm.api.local": "Local (auto-configured)",
           "easyswarm.api.gpu": "GPU models",
           "easyswarm.api.bitnet": "BitNet RAM models",
           "easyswarm.api.online": "Online APIs",
           "easyswarm.api.activate": "Activate Full Swarm",
           "easyswarm.status.assistants": "assistants active",
           "easyswarm.status.stop": "Stop",
           "easyswarm.resume.title": "Resume last swarm?",
           "easyswarm.resume.yes": "Resume",
           "easyswarm.resume.new": "Configure New",
           "easyswarm.downloading": "Downloading AI models...",
           "easyswarm.scanning": "Scanning your hardware...",
           "easyswarm.ready": "Your system is ready",
           "easyswarm.assistants.found": "Best configuration found",
           "easyswarm.nogpu": "No GPU detected — activating CPU-native Intelligence Swarm",
           "easyswarm.disklow": "Not enough disk space to download required models. Free up space and try again.",

[ ] 3.2.3  🌐 VALIDATE i18n — run validation command on all 11 files.
           All must return OK. Hard stop on any ERR. Fix before continuing.
```

---

## 3.3 — EasySwarmLocalButton Component

```
[ ] 3.3.1  Create: src/components/EasySwarmLocalButton.tsx
           File header required.
           Props: { workspaceContext: 'chat' | 'ide' | 'swarm' | 'orchestra' }

           Behavior:
           - Renders the red bee+house round button (36px)
           - Tooltip uses t('easyswarm.local.tooltip', ...)
           - On click: if no prior config → show intent picker (3-option inline popover)
           - On click: if prior config exists → show Resume dialog
           - While activating: shows spinner, tooltip text = t('easyswarm.local.activating')
           - While active: button becomes status indicator with stop control
           - On stop: returns to idle button state

           Rules:
           - No provider logic in this component (AI-1)
           - All API calls go through Tauri invoke
           - All displayed strings use t() — no hardcoded English

[ ] 3.3.2  Create: src/components/EasySwarmLocalButton.css
           File header required.
           Classes:
           - .esb-local           — base round button, 36px, background #CC0000
           - .esb-local:hover     — brightness(1.15), scale(1.04), transition 0.15s
           - .esb-local.active    — pulsing glow animation (red)
           - .esb-local.scanning  — spinning ring overlay
           - .esb-intent-popover  — intent picker popover (above button)
           - .esb-intent-option   — radio-style option row
           - .esb-intent-go       — confirm button
           - .esb-status-bar      — active status text beside button
           - .esb-stop-btn        — [×] stop control
           No raw color values — use CSS vars from Governance design system.
           #CC0000 is the one permitted exception (brand-specific red).

[ ] 3.3.3  Intent picker — inline popover (not modal, not full overlay):
           Appears directly above the button on click.
           Three radio options: code / writing / general
           Default selection: general
           [Go] button submits intent and dismisses popover
           Closes on Escape or outside click
           All text via t()
```

---

## 3.4 — FullSwarmButton Component

```
[ ] 3.4.1  Create: src/components/FullSwarmButton.tsx
           File header required.
           Props: { workspaceContext: 'chat' | 'ide' | 'swarm' | 'orchestra' }

           Behavior:
           - Renders the bee+globe shield button (36px)
           - Tooltip uses t('easyswarm.full.tooltip', ...)
           - On click: shows API source checklist (popover, same inline approach)
           - Checklist: local GPU + BitNet always shown as pre-checked (read-only checked)
           - Checklist: online providers pulled from keys.db via Tauri invoke
           - Only providers with a valid key appear in the list
           - Each provider pre-checked; user unchecks unwanted ones
           - [Activate Full Swarm] button submits and dismisses
           - While activating: spinner, status text
           - While active: status indicator with stop control
           - On stop: returns to idle button state

           Rules:
           - No API keys in React state (AI-6) — checklist shows provider names only
           - Provider list fetched via Tauri invoke (list_configured_providers command)
           - All strings via t()

[ ] 3.4.2  Create: src/components/FullSwarmButton.css
           File header required.
           Classes mirror EasySwarmLocalButton.css with full-swarm variants:
           - .esb-full           — base round button, 36px, accent blue (#5b6ef5)
           - .esb-full:hover     — brightness + scale, 0.15s
           - .esb-full.active    — pulsing glow (blue)
           - .esb-checklist      — provider checklist popover
           - .esb-checklist-section — section header (Local / Online APIs)
           - .esb-checklist-item — checkbox row
           - .esb-checklist-activate — confirm button

[ ] 3.4.3  Create Rust command: list_configured_providers()
           Returns Vec<ProviderInfo> { name: String, provider_type: String }
           Reads from models table — returns unique provider_types that have
           at least one model with a non-empty api_key_ref.
           Never returns key values — names only (AI-6).
           Register in lib.rs. cargo build — zero warnings.
```

---

## 3.5 — Place Buttons in All Four Workspaces

```
[ ] 3.5.1  Add both buttons to ChatWorkspace.tsx toolbar.
           Import EasySwarmLocalButton and FullSwarmButton.
           Place side by side in the model selection toolbar row.
           Pass workspaceContext="chat".
           Do not remove or rearrange existing controls.
           Run: npm run build — zero errors.

[ ] 3.5.2  Add both buttons to IdeWorkspace.tsx toolbar.
           Same pattern. workspaceContext="ide".
           Run: npm run build — zero errors.

[ ] 3.5.3  Add both buttons to SwarmModeWorkspace.tsx toolbar.
           workspaceContext="swarm".
           Run: npm run build — zero errors.

[ ] 3.5.4  Add both buttons to OrchestraModeWorkspace.tsx toolbar.
           workspaceContext="orchestra".
           Run: npm run build — zero errors.

[ ] 3.5.5  Visual check: start dev server. Open each of the 4 workspaces.
           Confirm both buttons appear, tooltips work on hover.
           Confirm intent picker opens/closes correctly.
           Confirm checklist popover opens/closes correctly.
           Confirm no layout regressions in existing controls.
```

---

---

# GATE 4 — BitNet Full Integration

---

## 🔴 READ GOVERNANCE — Gate 4 Start

```
[ ] 4.0  Re-read governance/MoreAI Governance.md in full before any Gate 4 work.
         Output the AI Task Gate acknowledgement block.
         Confirm AI-13 (local-first) — BitNet models are local, no cloud.
         Confirm AI-22 — all model downloads happen inside the app, no terminal.
         Confirm AI-3 — BitNet models will be added to the Model Registry (SQLite),
         not hardcoded anywhere.
```

---

## 4.1 — BitNet Model Identification

```
[ ] 4.1.1  Define the BitNet detection rule in src/utils/quantUtils.ts:
           Add export function isBitNet(modelName: string): boolean
           Rule: returns true if the model name contains 'bitnet' or 'b1.58'
           (case-insensitive). No other heuristics.

[ ] 4.1.2  Add BitNet badge to OllamaModelPickerModal.tsx alongside existing quant badges.
           Badge label: 'BitNet', CSS class: omp-quant-bitnet
           Color: distinct from existing quant colors — use purple-pink (#a855f7)
           Same tooltip pattern as existing quant badges.
           All tooltip text via t() with i18n key 'quant.bitnet.title'.

[ ] 4.1.3  Add 'quant.bitnet.title' to all 11 i18n files.
           Value: "1-bit model — runs entirely on CPU/RAM. No GPU required."
           Use safe PowerShell insertion method for zh.json.

[ ] 4.1.4  🌐 VALIDATE i18n — run validation command. All 11 OK before continuing.

[ ] 4.1.5  Add BitNet badge to ModelSelect.tsx (shared dropdown) using same isBitNet() check.
           Add .ms-quant-bitnet CSS class to ModelSelect.css — same purple-pink color.

[ ] 4.1.6  Add BitNet badge to ChatWorkspace.tsx local models table.
           Same isBitNet() check, same ms-quant-bitnet CSS class.
           Confirm layout still correct with BitNet badge alongside model name.

[ ] 4.1.7  Run: npm run build — zero TypeScript errors. Fix before continuing.
```

---

## 4.2 — BitNet Model Download UI

```
[ ] 4.2.1  Create: src/components/BitNetModelBrowser.tsx
           File header required.
           A panel that shows curated BitNet models available for download.
           Data source: model_registry.json bitnet_candidates from all intents (deduplicated).
           For each model, show:
           - Model name (human-readable, derived from tag)
           - Estimated RAM required (from bitnet_ram_mb in model_registry.json)
           - Download status: Not Downloaded / Downloading (with %) / Downloaded
           - [Download] button if not downloaded
           - Download triggered via Tauri invoke to ollama_pull command (if it exists)
             or a new pull_ollama_model command
           All text via t(). No hardcoded English.

[ ] 4.2.2  Implement Rust command: pull_ollama_model(model_tag: String)
           Calls `ollama pull <tag>` as a child process.
           Streams progress back via Tauri events: ollama:pull:progress:{tag}
           Event payload: { tag: String, percent: f32, status: String }
           Emits ollama:pull:complete:{tag} on success.
           Emits ollama:pull:error:{tag} on failure (with message in plain English).
           Never surfaces raw process output to the UI — translate to plain English.
           Register in lib.rs. cargo build — zero warnings.

[ ] 4.2.3  Create: src/components/BitNetModelBrowser.css
           File header required.
           Clean panel layout. Uses design tokens from Governance.
           No raw color values.

[ ] 4.2.4  Add BitNetModelBrowser to the Ollama/Models section of the app
           (wherever OllamaModelPickerModal is accessed from — confirm exact location).
           Tab or section labelled with i18n key 'bitnet.browser.title'.

[ ] 4.2.5  Add i18n keys for BitNet browser to all 11 files:
           "bitnet.browser.title": "BitNet Models",
           "bitnet.browser.subtitle": "1-bit models that run entirely on CPU and RAM. No GPU required.",
           "bitnet.browser.ram.required": "RAM required",
           "bitnet.browser.download": "Download",
           "bitnet.browser.downloading": "Downloading...",
           "bitnet.browser.downloaded": "Ready",
           "bitnet.browser.notdownloaded": "Not downloaded",
           "bitnet.browser.error": "Download failed. Check your internet connection and try again.",

[ ] 4.2.6  🌐 VALIDATE i18n — all 11 OK before continuing.

[ ] 4.2.7  Run: npm run build — zero errors. Fix before continuing.

[ ] 4.2.8  Manual test: open BitNet Model Browser. Confirm model list loads.
           Trigger a download on a small model. Confirm progress events arrive
           and progress bar updates. Confirm completion state.
```

---

## 4.3 — BitNet Models in Model Registry

```
[ ] 4.3.1  Confirm that BitNet models pulled via pull_ollama_model are automatically
           discoverable via the existing Ollama model list command.
           If yes: no additional work needed — they appear in the existing model table.
           If no: extend list_ollama_models to include them.

[ ] 4.3.2  Confirm BitNet badge renders correctly in all four locations once a
           BitNet model is added to the local Ollama library:
           - OllamaModelPickerModal
           - ModelSelect dropdown
           - ChatWorkspace local models table
           - IdeWorkspace model selector
           Manual visual check required.

[ ] 4.3.3  Confirm BitNet models can be selected and used for inference in:
           - Chat workspace (send a test prompt — confirm response streams)
           - IDE workspace (run a code completion — confirm streams)
           - Swarm workspace (add as a lane — confirm independent task execution)
           - Orchestra workspace (add as an agent — confirm it participates)
           Document any provider-type changes needed (BitNet via Ollama uses same
           openai_compatible adapter — should work with no changes).
```

---

---

# GATE 5 — Auto-Swarm Activation

---

## 🔴 READ GOVERNANCE — Gate 5 Start

```
[ ] 5.0  Re-read governance/MoreAI Governance.md in full before any Gate 5 work.
         Output the AI Task Gate acknowledgement block.
         Confirm AI-4 (one failed model cannot affect others).
         Confirm AI-7 (no blocking on slowest model).
         Confirm AI-8 (streaming mandatory for all model calls).
```

---

## 5.1 — Rust: Swarm Configuration Builder

```
[ ] 5.1.1  Create: src-tauri/src/swarm_builder.rs
           File header required.

           Implement build_swarm_config(
               profile: SystemProfile,
               intent: String,
               mode: String,              // "local" | "full"
               api_provider_ids: Vec<String>  // empty for local mode
           ) -> SwarmConfiguration

           Logic:
           1. Call calculate_headroom() to get model slots
           2. For gpu_model_slots: check if each model is already in Ollama local library.
              If yes: use it. If no: add to pending_downloads list.
           3. For ram_model_slots (BitNet): same check.
           4. For api_provider_ids: fetch model records from models table by provider_type.
              Take first enabled model for each provider. Never fetch keys.
           5. Return SwarmConfiguration with:
              - gpu_lanes: Vec<String> (model tags to use)
              - ram_lanes: Vec<String> (BitNet model tags to use)
              - api_lane_model_ids: Vec<String> (model registry IDs)
              - pending_downloads: Vec<String> (model tags to pull first)
              - vram_budget_mb, ram_budget_mb

[ ] 5.1.2  Implement activate_easy_swarm(config: SwarmConfiguration, workspace: String)
           Tauri command.
           Steps:
           1. If pending_downloads is non-empty: emit swarm:downloading event,
              pull each model sequentially (GPU lanes first), emit progress.
           2. For each gpu_lane model: register temporarily in the session's active
              model set (reuse existing session/model activation logic).
           3. For each ram_lane BitNet model: same.
           4. For each api_lane: use existing model IDs — already in registry.
           5. Persist SwarmConfiguration to swarm_configurations table.
           6. Emit swarm:activated event with lane summary.
           All errors per-lane (AI-4). One failed download does not block others.
           Register in lib.rs. cargo build — zero warnings.

[ ] 5.1.3  Implement stop_easy_swarm() Tauri command.
           Deactivates the current swarm configuration.
           Emits swarm:stopped event.
           Does not delete swarm_configurations row (needed for Quick Resume).
           Register in lib.rs.
```

---

## 5.2 — Frontend: Swarm Activation Flow

```
[ ] 5.2.1  Wire EasySwarmLocalButton to:
           1. invoke('scan_hardware') on first press
           2. invoke('calculate_headroom', { intent })
           3. invoke('build_swarm_config', { ... mode: 'local' })
           4. invoke('activate_easy_swarm', { config, workspace: workspaceContext })
           Listen for swarm:downloading, swarm:activated, swarm:stopped events.
           Update button state accordingly.
           Show downloading progress inline in status bar.

[ ] 5.2.2  Wire FullSwarmButton to same flow with mode: 'full' and
           selected api_provider_ids from the checklist.

[ ] 5.2.3  Add swarm event listeners (Tauri listen()) for:
           - swarm:downloading  → show progress
           - swarm:activated    → show active status, update button
           - swarm:stopped      → reset to idle
           - swarm:lane:error   → show per-lane toast, do not halt swarm (AI-4)
           All listener cleanup on component unmount.

[ ] 5.2.4  Add i18n keys for swarm activation events to all 11 files:
           "easyswarm.lane.error": "One assistant encountered an issue. The rest continue.",
           "easyswarm.download.progress": "Downloading {{model}}... {{percent}}%",
           "easyswarm.download.starting": "Preparing your AI team...",
           "easyswarm.activated.summary": "{{count}} assistants active",

[ ] 5.2.5  🌐 VALIDATE i18n — all 11 OK before continuing.

[ ] 5.2.6  Run: npm run build — zero errors.

[ ] 5.2.7  End-to-end test (local swarm):
           Open Chat workspace. Press red Easy Swarm button.
           Select "General". Press Go.
           Confirm hardware scan runs (< 2 seconds).
           Confirm models activate (or download begins if not local).
           Confirm status bar shows "X assistants active".
           Send a prompt. Confirm responses stream from all active lanes independently.
           Press stop. Confirm swarm deactivates.
```

---

---

# GATE 6 — VRAM Guard

---

## 🔴 READ GOVERNANCE — Gate 6 Start

```
[ ] 6.0  Re-read governance/MoreAI Governance.md in full before any Gate 6 work.
         Output the AI Task Gate acknowledgement block.
         Confirm AI-21: ResourceBudgetManager (VRAM Guard) has absolute authority
         to pause or kill tasks regardless of swarm priority.
         Confirm AI-15: VRAM Guard must never block the primary execution path.
```

---

## 6.1 — Rust: VramGuard Background Task

```
[ ] 6.1.1  Create: src-tauri/src/vram_guard.rs
           File header required.

           Constants:
           - POLL_INTERVAL_SECS: u64 = 5
           - PRESSURE_THRESHOLD_MB: u32 = 600     // free VRAM below this → demote
           - RECOVERY_THRESHOLD_MB: u32 = 1500    // free VRAM above this for 30s → offer restore
           - RECOVERY_HOLD_SECS: u64 = 30

           Implement VramGuard:
           - Spawned as a background Tokio task when a swarm activates
           - Polls available VRAM every POLL_INTERVAL_SECS seconds
           - If free VRAM < PRESSURE_THRESHOLD_MB: emit vram_guard:pressure event
             Payload: { free_mb: u32, action: "demoting_lane" }
             Internal: signal the swarm coordinator to move one GPU lane to CPU
           - If free VRAM > RECOVERY_THRESHOLD_MB for RECOVERY_HOLD_SECS:
             emit vram_guard:recovered event (UI can offer to restore — not automatic)
           - Stops when swarm is deactivated (watch channel signal)
           - No GPU = skip VRAM polling, task exits immediately

           This task is AI-15 compliant: runs entirely async, never blocks execution.
           It is AI-21 compliant: its demote signal overrides swarm scheduler.

[ ] 6.1.2  Wire VramGuard start/stop to swarm activation/deactivation in swarm_builder.rs.
           Guard starts after swarm:activated. Guard stops before swarm:stopped.
           cargo build — zero warnings.

[ ] 6.1.3  Add i18n keys for VRAM guard notifications to all 11 files:
           "vramguard.pressure": "Managing resources to keep your system stable.",
           "vramguard.recovered": "Resources freed. Swarm can be restored to full power.",
           "vramguard.restore": "Restore",

[ ] 6.1.4  🌐 VALIDATE i18n — all 11 OK before continuing.

[ ] 6.1.5  Frontend: listen for vram_guard:pressure and vram_guard:recovered events.
           On pressure: show non-blocking toast (bottom of screen, auto-dismiss 8s)
           with t('vramguard.pressure') text. No user action required.
           On recovered: show toast with restore option (t('vramguard.recovered') +
           t('vramguard.restore') button). Restore re-activates GPU lane.
           All toast text via t(). No hardcoded English.

[ ] 6.1.6  Run: npm run build — zero errors.
```

---

---

# GATE 7 — Smart Download Manager

---

## 🔴 READ GOVERNANCE — Gate 7 Start

```
[ ] 7.0  Re-read governance/MoreAI Governance.md in full before any Gate 7 work.
         Output the AI Task Gate acknowledgement block.
         Confirm AI-22: all download progress shown in UI, no terminal required.
```

---

## 7.1 — Download Queue Logic

```
[ ] 7.1.1  Extend pull_ollama_model (from 4.2.2) to support a queue:
           - Accept Vec<String> of model tags (ordered: GPU lanes first, RAM lanes second)
           - Download max 2 concurrently
           - Emit ollama:pull:queue:started with full tag list and total estimated GB
           - Emit ollama:pull:progress:{tag} per model
           - Emit ollama:pull:queue:complete when all done
           - If any model fails: emit ollama:pull:error:{tag} with plain-English message
             Continue remaining downloads (one failure does not block others — AI-4)

[ ] 7.1.2  Disk pre-flight check before any download begins:
           - Sum estimated sizes of all pending_downloads from model_registry.json
           - Compare to disk_free_gb from SystemProfile
           - If insufficient: emit ollama:pull:disk_insufficient event
             (UI shows t('easyswarm.disklow') — plain English, no sizes in MB)
           - Do not begin any downloads if disk check fails

[ ] 7.1.3  Frontend: aggregate progress display.
           When queue is active: show a compact download bar in the Easy Swarm
           button's status area: t('easyswarm.downloading') + "X / Y models"
           Individual model progress via per-tag events.
           On queue complete: transition to "X assistants active" status.
           All text via t().

[ ] 7.1.4  Add i18n keys to all 11 files:
           "download.queue.started": "Preparing your AI team...",
           "download.queue.progress": "Downloading {{current}} of {{total}} models",
           "download.queue.complete": "All models ready",
           "download.queue.failed": "Download failed for {{model}}. Continuing with available models.",

[ ] 7.1.5  🌐 VALIDATE i18n — all 11 OK before continuing.

[ ] 7.1.6  Run: npm run build — zero errors.
```

---

---

# GATE 8 — Quick Resume

---

## 🔴 READ GOVERNANCE — Gate 8 Start

```
[ ] 8.0  Re-read governance/MoreAI Governance.md in full before any Gate 8 work.
         Output the AI Task Gate acknowledgement block.
```

---

## 8.1 — Profile Persistence & Resume Flow

```
[ ] 8.1.1  Implement Rust command: get_last_swarm_config() -> Option<SwarmConfiguration>
           Reads most recent row from swarm_configurations ordered by last_used_at.
           Returns None if no prior config. Updates last_used_at on retrieval.
           Register in lib.rs. cargo build — zero warnings.

[ ] 8.1.2  On Easy Swarm button click (both local and full):
           1. invoke get_last_swarm_config()
           2. If result is Some AND all models in that config are still in local library:
              Show resume popover:
              "Resume last swarm?" + [Resume] [Configure New]
              [Resume] → skip hardware scan and intent picker, activate directly
              [Configure New] → normal intent picker flow
           3. If result is None or models no longer local: go straight to intent picker

[ ] 8.1.3  Resume activates in < 3 seconds when all models are already local.
           Verify this manually before marking complete.

[ ] 8.1.4  Add i18n keys already added in 3.2.2 (easyswarm.resume.*) — verify they exist.
           🌐 VALIDATE i18n if any new keys were added in this gate.

[ ] 8.1.5  Run: npm run build — zero errors.
```

---

---

# GATE 9 — Integration, Compliance & Final Validation

---

## 🔴 READ GOVERNANCE — Gate 9 Start (Full Compliance Review)

```
[ ] 9.0  Re-read governance/MoreAI Governance.md in full.
         Output the complete AI Task Gate acknowledgement block.
         This is the final compliance gate — every invariant must pass.
```

---

## 9.1 — Rust Compliance

```
[ ] 9.1.1  Run: cargo build --release — zero warnings, zero errors.
           Run: cargo clippy — address all clippy warnings before continuing.
           Run: cargo test — all tests pass.

[ ] 9.1.2  Verify all new .rs files have the correct file header (Governance standard).
           Files to check:
           - hardware_scan.rs
           - swarm_headroom.rs
           - swarm_builder.rs
           - vram_guard.rs
           Any file missing the header is a compliance FAIL.

[ ] 9.1.3  Verify no provider logic exists in any React component (AI-1).
           Grep: grep -r "fetch\|axios\|openai\|anthropic\|api_key" src/components/EasySwarm*.tsx
           Any hit is a FAIL.

[ ] 9.1.4  Verify no API keys pass through Tauri events (AI-6).
           grep -r "api_key\|apiKey\|secret\|token" src/hooks/useScanHardware.ts src/components/FullSwarmButton.tsx
           Any key value hit is a FAIL.

[ ] 9.1.5  Verify all DB writes use app_handle.path().app_data_dir() (no hardcoded paths).
           grep -r "C:\\\\Users\|/home/\|hardcode" src-tauri/src/hardware_scan.rs src-tauri/src/swarm_builder.rs
           Any hit is a FAIL.

[ ] 9.1.6  Verify migration files were not modified (AI-12 / Governance DB rules).
           git diff HEAD -- src-tauri/migrations/
           Any modification to an existing migration file is a FAIL.
           Only new migration files should appear as additions.
```

---

## 9.2 — Frontend & i18n Compliance

```
[ ] 9.2.1  Run: npm run build — zero TypeScript errors, zero warnings treated as errors.

[ ] 9.2.2  🌐 FINAL i18n VALIDATION — run validation command on all 11 files.
           All must return OK. This is a hard gate — do not proceed if any ERR.

[ ] 9.2.3  Verify all new .tsx and .css files have correct file headers.
           Files to check:
           - EasySwarmLocalButton.tsx / .css
           - FullSwarmButton.tsx / .css
           - BitNetModelBrowser.tsx / .css
           - EasySwarmIcon.tsx
           - FullSwarmIcon.tsx
           - useScanHardware.ts

[ ] 9.2.4  Verify no hardcoded English strings exist in any new component.
           grep -rn '"[A-Z]' src/components/EasySwarm*.tsx src/components/FullSwarm*.tsx src/components/BitNet*.tsx
           Review each hit — any user-visible string not wrapped in t() is a FAIL.
```

---

## 9.3 — Functional Testing (All 4 Workspaces)

```
[ ] 9.3.1  Chat workspace — Local Easy Swarm:
           - Button visible, tooltip correct
           - Intent picker opens/closes
           - Swarm activates (hardware scan → headroom → configure → activate)
           - Status bar shows correct count
           - Send prompt — all active lanes respond independently
           - Stop works — returns to idle

[ ] 9.3.2  Chat workspace — Full Swarm (with API):
           - Checklist shows configured providers from keys.db
           - Unchecking a provider removes it from activation
           - API lane models respond alongside local models
           - Independent failure of one lane does not affect others (AI-4)

[ ] 9.3.3  IDE workspace — both buttons:
           - Same functional checks as 9.3.1 and 9.3.2
           - Confirm code-intent default is appropriate for IDE context

[ ] 9.3.4  Swarm workspace — both buttons:
           - Buttons integrate without disrupting existing Swarm controls
           - Easy Button config does not conflict with manually configured swarm

[ ] 9.3.5  Orchestra workspace — both buttons:
           - Same checks

[ ] 9.3.6  BitNet model browser:
           - Opens from correct location
           - Model list renders with RAM estimates
           - Download flow works end to end
           - Downloaded models appear in Ollama model picker with BitNet badge
           - BitNet model can be used for inference in Chat and IDE

[ ] 9.3.7  Quick Resume:
           - Second press on button after prior activation shows resume dialog
           - Resume activates in < 3 seconds when models are already local
           - Configure New bypasses resume and goes to intent picker

[ ] 9.3.8  VRAM Guard:
           - Activate a swarm that uses GPU
           - Simulate VRAM pressure (open memory-intensive application)
           - Confirm pressure toast appears within 10 seconds
           - Confirm recovery toast appears when VRAM frees
           (Full automated VRAM pressure test is impractical; manual observation sufficient)

[ ] 9.3.9  No GPU machine simulation:
           - Set vram_total_mb = 0 in a test scan result
           - Confirm nogpu message appears (t('easyswarm.nogpu'))
           - Confirm BitNet RAM lanes activate as fallback
           - Confirm app does not crash or show raw error
```

---

## 9.4 — Governance Compliance Check (Final)

```
[ ] 9.4.1  Output the full MoreAI Governance.md Compliance Check block:

           ### MoreAI Governance.md Compliance Check
           - MoreAI Governance.md was re-read at task start: PASS / FAIL
           - No provider logic in React components (AI-1): PASS / FAIL
           - No HTTP polling introduced (AI-2): PASS / FAIL
           - No hardcoded model endpoints (AI-3): PASS / FAIL
           - No API keys in Tauri events or React state (AI-6): PASS / FAIL
           - No blocking on slowest model (AI-7): PASS / FAIL
           - Session Log writes regardless of model outcome (AI-5): PASS / FAIL
           - File headers present on all new/modified files: PASS / FAIL
           - No new migration files modified (new ones only): PASS / FAIL
           - Feature works with zero internet connection (AI-13 local-first): PASS / FAIL
           - No terminal instructions given to end users (AI-22): PASS / FAIL
           - VRAM Guard authority confirmed (AI-21): PASS / FAIL
           - Replay/background tasks non-blocking (AI-15): PASS / FAIL
           - All 11 i18n files validated and OK: PASS / FAIL

           Overall Status: PASS / FAIL

           Any FAIL = stop, fix the failing item, re-run this check.
           Do not mark Gate 9 complete with any FAIL outstanding.

[ ] 9.4.2  All 9 gates complete. All boxes checked in order.
           The Swarm Task List is complete.
           Update version in About modal, package.json, Cargo.toml, tauri.conf.json
           if this feature ships as a new version increment.
```

---

---

# APPENDIX — Standing Rules for This Task List

1. **Every task starts with a governance re-read** at the gate boundaries marked 🔴
2. **Every i18n edit ends with 🌐 VALIDATE** — no exceptions
3. **No task is skipped** — if a task is blocked, note the blocker and resolve it before advancing
4. **No raw color values** in CSS — use design tokens from Governance (exception: #CC0000 for Easy Swarm red)
5. **No hardcoded English** in any component — every user-visible string uses t()
6. **No terminal required** by the end user — every operation happens inside the app (AI-22)
7. **All new files** carry the correct copyright header (Rust, TSX, or CSS format per Governance)
8. **All new migrations** are additive only — never edit an existing .sql file
9. **cargo build** must be run after every Rust change — zero warnings before moving on
10. **npm run build** must be run after every frontend change — zero errors before moving on

---

*Created: 2026-05-15 | Author: Doug Trier / Trier OS*
*Roadmap reference: EasyButton Roadmap.md*
*Status: Ready for implementation — begin at Phase 0, Task 0.0*
