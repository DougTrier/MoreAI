# Text & Speech → Image Creator
## Picture Editor — AI Generation Bar
*Owner: Doug Trier / Trier OS*
*Created: 2026-06-06*

*Implementation status: 2026-06-08 — MVP text/speech prompt → image generation → cached metadata → canvas/layer insertion is implemented. Smart catalog, COE enhancement, queue/cancel, SQLite history, and inpainting remain follow-up work.*

### Implemented MVP Notes

- `image_server.py` now exposes `/generate`, writes PNG output plus JSON metadata to `~/.more_ai/image_generations/`, and records `generation_type`, seed, model, engine, and fingerprint.
- `generate_image` is registered as a Tauri command and emits `image:generation_progress` lifecycle events.
- Picture Editor now has a compact generation bar, speech-to-prompt capture, model/size/insert controls, editable generated image layers, export support, and recent generation history.
- Export now reads local/generated source files through the Tauri backend before canvas composition so PNG/JPEG/WEBP saves do not fail on tainted WebView canvases.
- If a compatible local diffusion model is not present, no image is produced. The editor preserves the prompt and offers a configured hosted image API model when one is available.
- Local setup is now an explicit opt-in path: when hardware is suitable, More AI can install the local diffusion runtime and download a real starter Stable Diffusion GGUF model, with size/license shown before download.
- Local image model discovery now scans More AI's image model folder plus common Hugging Face, LM Studio, ComfyUI, Automatic1111, Fooocus, and InvokeAI checkpoint locations. ComfyUI discovery is port-agnostic: More AI inspects local listening sockets, verifies the ComfyUI `/system_stats` response, maps the matched port back to its PID/process, and only then routes checkpoints through that running API. Other local checkpoint files are never mislabeled as the wrong backend.
- Paint filters obvious video, music, audio, and 3D model families out of the image-generation dropdown so the user only sees plausible image models.
- The Generate model dropdown shows runnable image-generation choices only. Downloaded local models that still need Diffusers, ComfyUI, or Automatic1111 are detected and summarized outside the picker instead of shown as disabled gray options; the top bar includes a visible "local found" status chip so the app does not imply local inventory is missing.
- The legacy `texttoimage` compatibility alias is hidden behind the concrete checkpoint entry, so the same ComfyUI model is not shown twice in Paint.
- More AI's own Hugging Face download cache is also scanned; repo-style Diffusers models such as DreamShaper XL appear in Paint as downloaded but marked as needing a Diffusers, ComfyUI, or Automatic1111 backend before local generation can run them.
- Hosted image generation now supports real image bytes from OpenAI-compatible image endpoints, Google/Gemini image models, and OpenRouter image-output routes. If none are configured, the editor offers OpenRouter/API-key setup or a manual web/Copilot handoff back into the editor.

---

## Governing Rules

These three rules govern every design decision in this document.
When in doubt, refer back to them.

> **Intent Persistence Rule**
> Once the user declares intent (Generate), the system owns all setup work required
> to fulfill that intent. Downloads, model loading, API configuration, verification,
> and recovery should never require the user to repeat their original action.

> **Sovereign Rule**
> Manual choices are authoritative. Automatic defaults are advisory.
> This applies to: model, resolution, sampler, steps, CFG, output format, seed — all parameters.
> COE may recommend. COE may not override.

> **"The user should feel like they never left."**
> This is the acceptance test for every state transition in the generation pipeline.

---

## Vision

The Picture Editor gets a first-class AI generation bar spanning the top of the canvas
(where the red rectangle placeholder sits today). A user can type a prompt or press a mic
button, speak naturally, and the generated image appears directly on the canvas as an
editable layer — no file hunting, no model setup, no separate window.

**The killer feature:** Speech → COE prompt cleanup → best-available local model → canvas
layer insert → full editing pipeline.

**The user chooses. The system orchestrates.**

---

## Architecture

```
User types or speaks
        ↓
Prompt bar (top of canvas)
        ↓
COE / Conductor
  - clean + enhance prompt
  - select best model for task + hardware
  - enforce GPU/VRAM budget
  - log generation metadata
        ↓
image_server.py (port 7871)
  Image Generation Backend
    Local starter: GGUF / stable-diffusion.cpp
    Local installed: ComfyUI checkpoint workflow API
    Future: native Diffusers / Automatic1111 route
  - GPU auto-detect → CUDA / MPS / CPU
  - streaming progress events
        ↓
Canvas layer insert
  - generated image → new canvas layer
  - editable immediately (crop, text, adjust, etc.)
  - prompt + seed stored for reproduction
```

---

## Status Key
- `[ ]` Not started
- `[~]` In progress
- `[x]` Complete

---

## Phase 1 — Generation Bar UI

**Goal:** The bar at the top of the canvas is fully interactive.

- [x] **1-1** Add generation bar container to `PictureEditorWorkspace.tsx` in the exact position of the red rectangle placeholder (full-width, top of canvas, above the drop zone)

- [~] **1-2** **Generation Source + Model Selector** (left side of bar)

  Full bar layout:
  ```
  [ Local | Online ]   Model: [ Auto / Recommended ▼ ]   [Prompt ...]   [Mic] [Generate]
  ```

  **Source toggle: `[ Local | Online ]`**
  - Local = only local installed + downloadable models shown
  - Online = only API-backed models shown (uses configured provider keys)
  - Persists across sessions in localStorage

  **Model dropdown contents:**
  ```
  Auto / Recommended
  ──────────────────
  Local Models  (shown when Local)
    FLUX Schnell GGUF         Installed   ~18s  6GB
    SD 1.5 GGUF               Installed   ~12s  4GB
    SDXL Turbo GGUF           Download    Needs 8GB VRAM  ↓
    SDXL Lightning            Incompatible (needs 10GB)   —

  Online Models  (shown when Online)
    OpenAI Image (DALL-E 3)   API key ✓
    Gemini Imagen             API key ✓
    Stability AI              No key — configure in Settings
    OpenRouter image routes   (from configured OpenRouter key)
  ```

  **Auto behavior:**
  - COE enabled → COE selects best model based on: prompt content, hardware, speed, quality, cost, availability
  - COE disabled → deterministic fallback: fastest installed local model that fits VRAM; if none, fastest available API
  - Estimated time + VRAM shown beside each model (e.g. `~18s  6GB`)

  **Sovereign rule: Manual selection always overrides Auto. COE may recommend but never override the user's chosen model.**

- [~] **1-3** Center: **Prompt text input**
  - Placeholder: "Describe what to generate…"
  - Stores last 20 prompts in localStorage for quick re-use (↑↓ arrow history)
  - Seed display (small, beside prompt) — click to lock seed or randomize
  - **Resolution preset** selector beside seed: `512×512 | 768×768 | 1024×1024 | Canvas Size`
    - "Canvas Size" matches the current canvas dimensions — most common choice
    - Incompatible resolutions for the selected model are dimmed

- [~] **1-4** Right side: **Mic button** (speech-to-prompt)
  - Uses browser SpeechRecognition (same as DugBee) → fills prompt input
  - Visual pulse animation + live transcript preview while listening
  - On recognition end → shows confirmation bar (see Phase 6-1), not immediate fire

- [x] **1-5** **Generate button** — primary action, disabled while generating or queued
- [~] **1-6** Progress bar under the generation bar: `Generating… Step 14/25` or `Queued (position 2)`
- [~] **1-7** CSS: `picture-gen-bar.css` — matches app dark theme, not a separate modal

---

## Phase 2 — Image Generation Backend (GGUF + ComfyUI)

**Goal:** `image_server.py` generates images from prompts using the best available honest backend:
ComfyUI when the selected checkpoint is served by ComfyUI, otherwise the starter GGUF/stable-diffusion.cpp path.

*GGUF chosen first because: works CPU and GPU, no transformers conflict, single dependency
(`stable-diffusion-cpp-python`), fastest path to a working generation on any hardware.*

*Note: `start_image_server`, `list_image_models`, `download_image_model` already exist as Tauri commands — extend these, do not duplicate.*

- [x] **2-1** Add `/generate` endpoint to `image_server.py` (GGUF backend plus ComfyUI route)
  - Input: `{ prompt, negative_prompt, model_id, width, height, steps, cfg_scale, seed }`
  - Output: SSE stream of `{ step, total_steps }` then `{ done: true, image_path }`
  - Uses `stable-diffusion-cpp-python` — handles CUDA, Metal, and CPU automatically
- [~] **2-2** GPU/CPU auto-detect at server startup
  - Attempt CUDA load → fall back to CPU if unavailable
  - Report detected backend and max safe resolution in `/health` response
- [~] **2-3** Add `generate_image` Tauri command in `src-tauri/src/commands/image_editor.rs`
  - Streams progress events `image:generation_progress { step, total }`
  - Returns final image path
  - Cancellable via `cancel_image_generation` command
- [x] **2-4** Add `get_image_generation_capabilities` Tauri command
  - Returns `{ backend, vram_total_gb, vram_free_gb, recommended_max_resolution, supports_gguf }`
  - Called on tab mount to populate model selector
- [x] **2-5** Add ComfyUI checkpoint route before native Diffusers
  - Detects a running ComfyUI API.
  - Lists ComfyUI `CheckpointLoaderSimple` checkpoints as runnable image models.
  - Sends selected checkpoints through a minimal ComfyUI text-to-image workflow.
  - Marks ComfyUI checkpoint files as needing ComfyUI when the backend is not reachable.
- [ ] **2-6** *(Post-MVP)* Add native `diffusers` safetensors path after canvas loop is proven working

---

## Phase 3 — Smart Model Catalog

**Goal:** Users see available and downloadable models inside Paint — no external hunting.

- [ ] **3-1** Model registry JSON (bundled in app resources)
  - Each entry: `{ id, name, description, type, vram_gb, quality_tier, tags[], hf_repo, file_name, size_gb, deprecated, added_date }`
  - Tags: `portrait`, `landscape`, `anime`, `photorealistic`, `illustration`, `icon`, `game`
  - Quality tiers: `fast` (GGUF/small), `balanced`, `quality` (full fp16)
- [ ] **3-2** Hardware compatibility scoring at runtime
  - Filter registry by detected VRAM — show compatible models first
  - Show incompatible models dimmed with "needs X GB VRAM" tooltip
  - CPU-safe models always shown (GGUF quantized ≤ 4-bit)
- [ ] **3-3** One-click model download from within the model dropdown
  - Progress bar in dropdown entry during download
  - Calls existing `download_image_model` command
  - Auto-selects model after download completes
- [ ] **3-4** Auto-update registry (online, optional)
  - On tab open, fetch updated registry JSON from a known URL if connected
  - Compare to bundled version — new models show "New" badge
  - Deprecated + unused (never run) models show "Deprecated" badge and can be hidden
  - Works fully offline with bundled registry — online update is additive only
- [ ] **3-5** Model usage tracking in SQLite
  - Log each generation: `model_id, prompt_hash, duration_ms, steps, resolution, timestamp`
  - "Last used" shown in dropdown
  - Models not used in 90 days eligible for "Deprecated" marking

- [ ] **3-6** Model Readiness Pipeline

  Every model in the dropdown has a computed readiness state. The Generate button behavior
  is driven entirely by that state — the user never has to diagnose setup themselves.

  **Full lifecycle state machine** — all states surface in the single progress bar from Phase 1-6.
  Users are patient when they can see progress. Users hate silent waits.

  ```
  [Ready] → [Downloading 45%] → [Verifying] → [Installing] → [Loading / Warming Up]
         → [Ready] → [Generating step 14/25] → [Complete]
  ```

  | State | What the user sees | What happens on Generate |
  |-------|-------------------|--------------------------|
  | **Ready** | Green dot | Generate immediately |
  | **Installed, not loaded** | Yellow `Warming up…` | Load model, show `Loading FLUX Schnell… 8s`, then auto-generate |
  | **Downloading** | Progress bar `Downloading… 45%` | After confirm-once: download in progress bar, then continues to verify |
  | **Verifying** | `Verifying…` | Hash check after download, then load, then generate |
  | **Download required** | Cloud icon + size | Ask once: "Download FLUX Schnell GGUF — 3.8 GB?" → full pipeline runs automatically after confirm |
  | **API key required** | Lock icon | "OpenAI Image requires an API key." + "Open Settings" → prompt preserved → return to Paint → auto-generate |
  | **Provider unavailable** | Red dot | "OpenAI is not responding. Try another model." — block generation |
  | **Incompatible hardware** | Dimmed + warning | Block, show recommended alternative — do not silently override |
  | **Verification failed** | Error icon | "Model file is corrupted. Re-download?" — quarantine until resolved |
  | **Update available** | Badge | Generate still works with current version; update is never blocking |

  **Every state transition preserves the pending prompt + seed + settings.**
  The user declared intent once. The system fulfills it — however long setup takes.
  *Intent Persistence Rule applies to the speech path too: a spoken prompt is preserved
  exactly like a typed one through downloads, key setup, or model load.*

  *Progress bar unification: all states (Downloading, Verifying, Loading, Generating) flow
  through the same Phase 1-6 progress bar. One unified experience, not multiple UI components.*

  *Safe-resolution snap: on model activate, silently use model's recommended resolution unless
  the user has manually pinned one. Automatic defaults are advisory — if the user set 1024×1024
  and the model recommends 512×512, the manual choice wins and a warning is shown instead.*

---

## Automation Rule — User Chooses, System Handles Setup

> **"The dropdown is choice. The pipeline is automation."**

The user should never have to manually install, activate, or configure a model
from inside the Picture Editor generation flow.

**Local model selected → Generate pressed:**
```
Check installed → Download if missing (ask once) → Verify hash
→ Load/activate → Snap resolution to safe default (if not pinned)
→ Generate → Cache (5-0-A) → Insert layer
```

**Online model selected → Generate pressed:**
```
Check API key → Check provider availability → Estimate cost (show once)
→ Send prompt → Cache returned image + metadata → Insert layer
```

**Full pipeline rules:**
- [ ] **AUTO-1** Model missing → ask once to download → user confirms → full pipeline runs automatically after
- [ ] **AUTO-2** API key missing → prompt user to Settings → preserve pending generation → auto-fire on return
- [ ] **AUTO-3** Model exceeds hardware → show recommended fallback → allow user to switch → do not silently override
- [ ] **AUTO-4** Auto mode + auto-download enabled → COE may download the selected model without asking
- [ ] **AUTO-5** Auto mode + auto-download disabled → COE selects from already-installed models only
- [ ] **AUTO-6** Manual selection is sovereign — COE may warn, COE may recommend, COE may not override
- [ ] **AUTO-7** Pending prompt + seed + settings survive any setup interruption (download, key setup, model load)
- [ ] **AUTO-8** On model activate: silently snap resolution to model's safe default unless user has pinned it
- [ ] **AUTO-9** "Warming up" state shown during model load with time estimate — never a silent hang

---

## Phase 4 — COE / Conductor Integration

**Goal:** COE acts as intelligent orchestrator between prompt and generation.

- [ ] **4-1** COE prompt enhancement
  - When "Auto (recommended)" model is selected, COE cleans and enhances the prompt
  - Example: "red barn at sunset" → "A photorealistic red barn at golden hour sunset, cinematic lighting, 4k, detailed"
  - Negative prompt auto-filled from model best-practices
  - Show enhanced prompt to user (editable before generating)
- [ ] **4-2** COE model selection
  - Based on: prompt tags (portrait/landscape/etc.), detected VRAM, user's previously successful model
  - Returns recommended model + reasoning ("Chose FLUX-Schnell: fast, fits 8GB VRAM, matches 'photorealistic' tag")
- [ ] **4-3** COE governance
  - Enforce max concurrent generations (1 at a time)
  - VRAM budget: if Music Engine or Voice is running, reduce max resolution
  - Log every generation to `model_scores.db` for quality tracking
- [ ] **4-3-B** Generation Queue (prevents edge cases when users click fast)
  - Queue additional requests while a generation is active
  - Show queue position in progress bar: `Queued (position 2 of 3)`
  - Allow cancel of any queued job individually
  - Queue survives UI refresh (persisted, not in-memory only)
  - *My note: users doing Variations rapidly will hit this immediately. Build it with Phase 4, not later.*
- [ ] **4-3-C** Pre-generation estimates (optional, shows before Generate fires)
  - `Estimated: ~18 sec  ~2.4 GB VRAM`
  - Derived from: model benchmarks in catalog + detected hardware
  - Appears as small text beside Generate button when model is known
---

## Phase 5 — Canvas Integration + History

**Goal:** Generated images land on the canvas as editable layers, with a complete history
and seed management system. History belongs here — it's a Paint experience, not COE logic.

### 5-0 — Image Cache (always runs first, before canvas insert)

Every generation writes two files before the canvas is touched:

```
~/.more_ai/generated_images/
    {timestamp}_{seed}.png
    {timestamp}_{seed}.json
```

`metadata.json` content:
```json
{
  "prompt": "red barn at sunset",
  "negative_prompt": "...",
  "seed": 12345,
  "model": "flux-schnell-q4",
  "steps": 25,
  "cfg": 7.0,
  "width": 512,
  "height": 512,
  "duration_ms": 18400,
  "timestamp": "2026-06-06T17:45:00Z"
}
```

This metadata becomes gold: regeneration, remixing, version comparison, model benchmarking,
AI gallery, and export history all depend on it. Build it before the canvas insert so it's
never missing.

- [x] **5-0-A** Write image + metadata JSON to `~/.more_ai/image_generations/` on every generation
- [ ] **5-0-B** Add SQLite table `image_generations` (mirrors metadata.json — queryable)
  - Migration file in `src-tauri/migrations/`
- [ ] **5-0-C** Add `list_image_generations` and `delete_image_generation` Tauri commands
- [x] **5-0-D** `generation_type` field reserved in metadata now (zero cost, prevents future DB redesign)
  ```json
  { "generation_type": "txt2img" }
  ```
  Future values: `img2img`, `inpaint` — when Phase 7 arrives the database is already ready.
  *My note: add this now. Adding a nullable column post-launch while users have thousands of rows is annoying.*

- [~] **5-0-E** Generation fingerprint in metadata + SQLite
  - Answers "why doesn't this regenerate the same image after a model update?"
  ```json
  {
    "model_hash": "sha256 of model file",
    "model_version": "flux-schnell-q4_k_m",
    "prompt_hash": "sha256 of exact prompt string",
    "seed": 12345
  }
  ```
  - `model_hash` + `seed` together uniquely identify a reproducible generation
- [ ] **5-0-F** Reserve future SQLite fields (zero cost now, very useful later)
  - `favorite BOOLEAN DEFAULT 0` — users will have hundreds of generations; favorites filter is essential
  - `rating INTEGER NULL` — 1-5 star rating for model benchmarking and personal curation
- [ ] **5-0-G** Crash recovery on Picture Editor startup
  - Scan `~/.more_ai/generated_images/` for PNG files
  - Compare against `image_generations` SQLite table
  - Any PNG with no matching row = orphaned generation from a crash
  - Offer "Restore session" — re-register orphaned files, show in history panel
  - *My note: you already cache everything in 5-0-A. This is 20 lines of code that saves a user's interrupted 60-second generation.*

### 5-1 through 5-5 — Canvas Insert & Controls

- [x] **5-1** Generated image auto-inserts as a new canvas layer
  - Centers on canvas at full canvas size by default
  - User can move/resize/crop/delete immediately
  - If canvas is empty, generated image becomes the base layer
- [x] **5-2** "Replace canvas" vs "Insert as layer" toggle in the generation bar
- [x] **5-3** Export formats already supported (PNG, JPEG, WEBP) work with generated images
- [~] **5-4** Seed pinning: lock icon beside seed number → same seed reproducible
- [ ] **5-5** "Variations" button: re-run same prompt with 4 different seeds, show grid picker

### 5-6 — Generation History Panel

*Moved from Phase 4 — history is a Paint experience, not COE intelligence.*

- [~] **5-6-A** Collapsible history panel below canvas
  - Shows last 20 generations: thumbnail, prompt excerpt, model name, seed, duration
  - Loaded from `list_image_generations` command (reads 5-0-B table)
- [x] **5-6-B** Click to re-insert image onto current canvas
- [ ] **5-6-C** "Remix" button: locks seed, lets user edit prompt → re-generates
- [ ] **5-6-D** "Compare" button: place two generations side-by-side on canvas

---

## Phase 6 — Speech-to-Image Pipeline

**Goal:** Speak → generate → canvas. Hands-free creation.

- [~] **6-1** Mic button in generation bar triggers browser SpeechRecognition
  - On final transcript → fills prompt field
  - Shows confirmation bar: **`Heard: "A castle on a hill"  [Generate ▶]  [Edit]`**
  - 2-second countdown then auto-fires — user can cancel or edit before it triggers
  - Setting: ☑ **Auto-generate after speech** (default ON, in Settings → Picture Editor)
  - Why the countdown matters: recognition can finalize on "A castle on a hill uh…" — a 2-second
    window lets the user cancel without waiting 20-60 seconds for an unwanted generation
- [ ] **6-2** DugBee voice commands routed to Picture Editor when active tab
  - "Generate a [description]" → fills prompt + shows confirmation bar
  - "Make it [style]" → appends style modifier + confirmation bar
  - "Darker", "More colorful", "Add text [X]" → modifier prompts
- [ ] **6-3** COE processes speech prompt (same as text path — cleaning, model selection)
- [~] **6-4** Visual feedback during recognition: animated mic pulse + live transcript preview
  in the prompt field so the user can see what's being heard in real time

---

## Phase 7 — Inpainting (Post-MVP)

*Deferred — build after Phases 1-6 are verified working.*

- [ ] **7-1** Select canvas region (rectangular or freehand mask)
- [ ] **7-2** Speak or type: "Replace this area with [description]"
- [ ] **7-3** Inpaint via img2img endpoint in image_server.py
- [ ] **7-4** Preview before committing to canvas

---

## Technical Notes

### Existing Infrastructure to Reuse
| What | Where | Status |
|------|-------|--------|
| `start_image_server` command | `image_editor.rs` | ✅ Exists |
| `list_image_models` command | `image_editor.rs` | ✅ Exists |
| `download_image_model` command | `image_editor.rs` | ✅ Exists |
| `get_image_gpu_info` command | `image_editor.rs` | ✅ Exists |
| Text-to-Image tool entry (line 1764) | `PictureEditorWorkspace.tsx` | ✅ Stub exists |
| `image_server.py` (port 7871) | root | ✅ Exists (processing only) |
| Browser SpeechRecognition | `BeeStrip.tsx` | ✅ Pattern established |
| COE orchestration | `cli_bus.rs`, engine | ✅ Available |

### New Dependencies (MVP — GGUF first)
- `stable-diffusion-cpp-python` — GGUF inference, CPU + CUDA + Metal, no transformers conflict
- Add to `workload-matrix.json` as isolated `image-generation` environment

### Post-MVP Dependencies
- `diffusers` — safetensors/fp16 inference (add after canvas loop proven)
- Check transformers version conflict against ACE-Step before enabling

### Key Principle
This must be **first-class and flawless**. No half-built UI, no "coming soon" states in the
generation bar. Every gate must be verified working before the next opens.

### What NOT to Build (scope guardrail)
These are Phase 20+ features. Do not add them to this document or this codebase pass:
- LoRA management or fine-tuning UI
- ControlNet / IP-Adapter integration
- Multi-model blending or prompt fusion
- Prompt marketplace or community sharing
- Cloud image APIs (beyond standard provider keys already in More AI)
- Agent image critique loops
- Automatic upscaling pipelines
- Style transfer from reference images

**The sovereign rule:** Manual model selection overrides everything.
COE may recommend. COE may not override. The user decides.

---

## Build Order

*Revised per ChatGPT review 2026-06-06: move canvas insert before catalog and COE.
The MVP magic is "I speak → image appears in Paint as a layer" — prove that first.*

| Step | Phase | Why this order |
|------|-------|---------------|
| 1 | Phase 1 — Generation bar UI | Get the layout right; can use placeholder while backend builds |
| 2 | Phase 2 — /generate backend (GGUF + ComfyUI) | One real end-to-end generation with the best available honest local backend |
| 3 | Phase 5 — Canvas insert as layer | This IS the killer feature — prove the full loop before polish |
| 4 | Phase 6 — Speech-to-image | Reuses existing ASR; layer 3 already works so this is just wiring |
| 5 | Phase 3 — Smart model catalog | Polish/intelligence — add after MVP loop is flawless |
| 6 | Phase 4 — COE intelligence | Smart model selection, prompt enhancement, governance |
| 7 | Phase 7 — Inpainting | Post-MVP stretch goal |

**First gate:** Phase 1 bar is pixel-perfect + Phase 2 generates one real image end-to-end.
**MVP gate:** Phases 1-3 (5) complete — user can speak, image appears on canvas as a layer.

---

*"The MVP magic is not the catalog. The MVP magic is: I speak → image appears in Paint as a layer."*
— ChatGPT review, 2026-06-06
