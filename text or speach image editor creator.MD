# Text & Speech → Image Creator
## Picture Editor — AI Generation Bar
*Owner: Doug Trier / Trier OS*
*Created: 2026-06-06*

---

## Vision

The Picture Editor gets a first-class AI generation bar spanning the top of the canvas
(where the red rectangle placeholder sits today). A user can type a prompt or press a mic
button, speak naturally, and the generated image appears directly on the canvas as an
editable layer — no file hunting, no model setup, no separate window.

**The killer feature:** Speech → COE prompt cleanup → best-available local model → canvas
layer insert → full editing pipeline.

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
    MVP:    GGUF / stable-diffusion.cpp
    Future: safetensors (diffusers), ckpt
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

- [ ] **1-1** Add generation bar container to `PictureEditorWorkspace.tsx` in the exact position of the red rectangle placeholder (full-width, top of canvas, above the drop zone)
- [ ] **1-2** Left side: **Model selector dropdown**
  - Shows all hardware-compatible models (name, VRAM requirement, quality tier)
  - "Auto (recommended)" as default — lets COE pick
  - Download icon next to uninstalled models
  - Dimmed/unavailable styling for models that exceed detected VRAM
- [ ] **1-3** Center: **Prompt text input**
  - Placeholder: "Describe what to generate…"
  - Stores last 20 prompts in localStorage for quick re-use (↑↓ arrow history)
  - Seed display (small, beside prompt) — click to lock seed or randomize
- [ ] **1-4** Right side: **Mic button** (speech-to-prompt)
  - Uses browser SpeechRecognition (same as DugBee) → fills prompt input
  - Visual pulse animation while listening
  - On recognition end → auto-trigger generation
- [ ] **1-5** **Generate button** — primary action, disabled while generating
- [ ] **1-6** Progress bar under the generation bar showing step count during generation
- [ ] **1-7** CSS: `picture-gen-bar.css` — matches app dark theme, not a separate modal

---

## Phase 2 — Image Generation Backend (GGUF-first)

**Goal:** `image_server.py` generates images from prompts using GGUF/stable-diffusion.cpp only.
Prove the end-to-end loop with one backend before adding more.

*GGUF chosen first because: works CPU and GPU, no transformers conflict, single dependency
(`stable-diffusion-cpp-python`), fastest path to a working generation on any hardware.*

*Note: `start_image_server`, `list_image_models`, `download_image_model` already exist as Tauri commands — extend these, do not duplicate.*

- [ ] **2-1** Add `/generate` endpoint to `image_server.py` (GGUF backend only)
  - Input: `{ prompt, negative_prompt, model_id, width, height, steps, cfg_scale, seed }`
  - Output: SSE stream of `{ step, total_steps }` then `{ done: true, image_path }`
  - Uses `stable-diffusion-cpp-python` — handles CUDA, Metal, and CPU automatically
- [ ] **2-2** GPU/CPU auto-detect at server startup
  - Attempt CUDA load → fall back to CPU if unavailable
  - Report detected backend and max safe resolution in `/health` response
- [ ] **2-3** Add `generate_image` Tauri command in `src-tauri/src/commands/image_editor.rs`
  - Streams progress events `image:generation_progress { step, total }`
  - Returns final image path
  - Cancellable via `cancel_image_generation` command
- [ ] **2-4** Add `get_image_generation_capabilities` Tauri command
  - Returns `{ backend, vram_total_gb, vram_free_gb, recommended_max_resolution, supports_gguf }`
  - Called on tab mount to populate model selector
- [ ] **2-5** *(Post-MVP)* Add `diffusers` safetensors path after canvas loop is proven working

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

- [ ] **5-0-A** Write image + metadata JSON to `~/.more_ai/generated_images/` on every generation
- [ ] **5-0-B** Add SQLite table `image_generations` (mirrors metadata.json — queryable)
  - Migration file in `src-tauri/migrations/`
- [ ] **5-0-C** Add `list_image_generations` and `delete_image_generation` Tauri commands
- [ ] **5-0-D** Generation fingerprint in metadata + SQLite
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
- [ ] **5-0-E** Reserve future fields in `image_generations` SQLite table (zero cost now, very useful later)
  - `favorite BOOLEAN DEFAULT 0` — users will have hundreds of generations; favorites filter is essential
  - `rating INTEGER NULL` — 1-5 star rating for model benchmarking and personal curation

### 5-1 through 5-5 — Canvas Insert & Controls

- [ ] **5-1** Generated image auto-inserts as a new canvas layer
  - Centers on canvas at full canvas size by default
  - User can move/resize/crop/delete immediately
  - If canvas is empty, generated image becomes the base layer
- [ ] **5-2** "Replace canvas" vs "Insert as layer" toggle in the generation bar
- [ ] **5-3** Export formats already supported (PNG, JPEG, WEBP) work with generated images
- [ ] **5-4** Seed pinning: lock icon beside seed number → same seed reproducible
- [ ] **5-5** "Variations" button: re-run same prompt with 4 different seeds, show grid picker

### 5-6 — Generation History Panel

*Moved from Phase 4 — history is a Paint experience, not COE intelligence.*

- [ ] **5-6-A** Collapsible history panel below canvas
  - Shows last 20 generations: thumbnail, prompt excerpt, model name, seed, duration
  - Loaded from `list_image_generations` command (reads 5-0-B table)
- [ ] **5-6-B** Click to re-insert image onto current canvas
- [ ] **5-6-C** "Remix" button: locks seed, lets user edit prompt → re-generates
- [ ] **5-6-D** "Compare" button: place two generations side-by-side on canvas

---

## Phase 6 — Speech-to-Image Pipeline

**Goal:** Speak → generate → canvas. Hands-free creation.

- [ ] **6-1** Mic button in generation bar triggers browser SpeechRecognition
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
- [ ] **6-4** Visual feedback during recognition: animated mic pulse + live transcript preview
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

---

## Build Order

*Revised per ChatGPT review 2026-06-06: move canvas insert before catalog and COE.
The MVP magic is "I speak → image appears in Paint as a layer" — prove that first.*

| Step | Phase | Why this order |
|------|-------|---------------|
| 1 | Phase 1 — Generation bar UI | Get the layout right; can use placeholder while backend builds |
| 2 | Phase 2 — /generate backend (GGUF only) | One real end-to-end generation with the simplest backend |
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
