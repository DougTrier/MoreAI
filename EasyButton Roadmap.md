# Easy Button — Auto-Swarm Orchestrator
## More AI by Trier OS | Product Roadmap

> "The user provides the Idea. More AI provides the Intelligence Architecture."

---

## Vision

In 2026 every AI tool requires the user to be a Model Manager, a Prompt Engineer, or a Systems Administrator. **Easy Button eliminates that entirely.**

The user clicks one button. More AI silently audits their hardware, calculates usable headroom (leaving enough for normal computer use — browser, other apps), picks the best models that fit in that space, and activates a configured swarm. No VRAM math. No quantization decisions. No model names.

**The app is unchanged.** Easy Button is an opt-in feature — a round button that appears in sections where it adds value (Chat, IDE, Swarm, Orchestra). Power users ignore it. Everyone else hits it and gets to work.

This is the Steve Jobs moment: the technology disappears and the outcome remains.

---

## Core Design Principle — KISS

**One rule drives everything:**

> Audit total resources → subtract usability reserve → fill the remainder with the best models that fit.

No complex tier matrix. No named tiers. No user configuration. The headroom calculation is done once at button press and the result is applied immediately.

**Usability reserve (fixed, not user-configurable):**
- GPU VRAM: reserve 2 GB for OS, display driver, and browser
- System RAM: reserve 8 GB for OS and other apps
- CPU threads: leave 2 cores free for background system tasks

Everything above those reserves is fair game for the swarm. Lean conservative — a user opening Chrome mid-run should never hit a wall.

---

## Phase 1 — Hardware Handshake (The Scan)

**What it does:** Silent 1-second system audit when the Easy Button is first pressed.

**Data collected:**
| Signal | Source | Why |
|---|---|---|
| GPU VRAM total (MB) | `sysinfo` crate | Available headroom after 2 GB reserve |
| GPU VRAM currently free (MB) | `sysinfo` / NVML | Real available right now, not theoretical |
| System RAM total (MB) | `sysinfo` | Available headroom after 8 GB reserve |
| CPU logical cores | `sysinfo` | Sets BitNet thread budget (total minus 2) |
| Disk free space (GB) | `sysinfo` | Pre-flight: enough to download selected models? |

**Output:** A `SystemProfile` struct persisted to `more_ai.db`:
```rust
pub struct SystemProfile {
    pub vram_total_mb: u32,
    pub vram_available_mb: u32,   // snapshot at scan time
    pub ram_total_mb: u64,
    pub cpu_cores: u32,
    pub disk_free_gb: u32,
    pub scanned_at: DateTime<Utc>,
}
```

**Re-scans:** Each time the Easy Button is pressed (always fresh — VRAM free changes constantly).

---

## Phase 2 — Headroom Calculation

**What it does:** Converts raw hardware numbers into a lane budget in one pass.

```
usable_vram = vram_available_mb - 2048          // subtract 2 GB reserve
usable_ram  = ram_total_mb - 8192               // subtract 8 GB reserve
cpu_budget  = cpu_cores - 2                     // leave 2 cores free

gpu_lanes   = how many models fit in usable_vram at each quant size
ram_lanes   = how many BitNet models fit in usable_ram
```

**Quant selection rule:** Pick the highest quantization that fits the usable VRAM budget for the primary lane, then fill secondary lanes with what remains. Never exceed budget. If nothing fits in VRAM, fall back to CPU-only mode with BitNet.

**BitNet rule:** Fill available RAM headroom with BitNet models. A machine with 96 GB RAM and 8 GB reserve has 88 GB for BitNet — that runs multiple large BitNet agents simultaneously.

**No tier names shown to the user.** The result is presented simply:

```
Your system is ready.
Best configuration found: 2 AI assistants active simultaneously.
```

---

## Phase 3 — The Two Buttons

### Concept

Two buttons, two modes. Both sit in the toolbar of applicable sections. Neither is the default state — they are opt-in every time.

| Button | Visual | Mode |
|---|---|---|
| **Local Easy Button** | Red round button (Staples-style) | Local models only — GPU + BitNet RAM |
| **Full Swarm Button** | Bee on a globe icon | Local + all configured online API providers |

### Placement

Both buttons appear together in sections where they apply:
- Chat workspace
- IDE workspace
- Swarm workspace
- Orchestra workspace

```
  ╭────╮  ╭────╮
  │ 🔴 │  │ 🐝🌐 │
  ╰────╯  ╰────╯
```

### Local Easy Button

**Visual:** Round button, Staples red (`#CC0000`), ~36px, with subtle "EASY" text or just the color — the reference lands without text.

**Tooltip:** *"Easy Button — automatically builds the best local AI team for your hardware. Private, free, no internet needed."*

**On click:** No overlay. Silent hardware scan → headroom calc → best local config activated immediately.

**Post-activation:**
```
🔴 Local Swarm active · 4 assistants   [×]
```

### Full Swarm Button (Bee on Globe)

**Visual:** Round button matching app design language. SVG icon: stylized bee overlapping a globe outline, both inside a circle. Same ~36px size as the red button.

**Tooltip:** *"Full Swarm — your local AI team plus your online providers working together. More power, bigger team."*

**On click:** Opens a compact checklist of every API provider with a valid key in Settings:

```
┌─────────────────────────────────────────┐
│  🐝🌐  Full Swarm — Choose your sources │
│                                         │
│  Local (auto-configured)                │
│  ✓  GPU models    ✓  BitNet RAM         │
│                                         │
│  Online APIs                            │
│  ☑  OpenRouter    ☑  Anthropic Direct  │
│  ☐  OpenAI        ☑  Google Gemini     │
│                                         │
│         [ Activate Full Swarm ]         │
└─────────────────────────────────────────┘
```

Only providers with a valid key in `keys.db` appear. No key = not listed. Pre-checked by default; user unchecks whatever they don't want this session.

**Post-activation:**
```
🐝 Full Swarm active · 6 assistants   [×]
```

### Concept Art (Official)

Both icons are locked. Source files saved to `src/assets/easybutton/`:

| File | Button |
|---|---|
| `easy_swarm_concept.png` | Local Easy Swarm — bee on house, red circle border |
| `swarm_globe_concept.png` | Full Swarm — bee on globe, shield shape |

Use these at full resolution for:
- Marketing and landing page
- Onboarding / first-run screen
- Tooltip preview image on hover

Use simplified flat SVGs for the actual toolbar buttons (see spec below).

### SVG Icon Spec (Gate 3 deliverable)

**Full Swarm SVG (bee on globe):**
- Shield outline as the button boundary
- Globe: circle with 2–3 latitude/longitude arcs, stroke only
- Bee: simplified silhouette (body oval + 2 wings) sitting on top of the globe
- Colors: blue globe, amber/black bee, no fine detail — must read at 36px
- Viewbox: 24×24, same format as Lucide icons already used in the app

**Local Easy Swarm SVG (bee on house):**
- Circle boundary with red border (`#CC0000`)
- House: simple outline — roof triangle + rectangle body, no window detail
- Bee: same simplified silhouette as above, sitting on the roof ridge
- Colors: red border, neutral house, amber/black bee
- Viewbox: 24×24

**Reference:** See `src/assets/easybutton/` for full-detail concept art to match the visual language at toolbar scale.

---

## Phase 4 — Model Selection by Task Intent

**What it does:** Maps the user's single-question answer to the best available models for their hardware headroom.

**Model registry** (`model_registry.json`) — bundled with the app, updatable:

```json
{
  "code": {
    "gpu_primary":   "qwen2.5-coder:32b-instruct-q5_K_M",
    "gpu_secondary": "deepseek-coder-v2:16b-lite-instruct-q4_K_M",
    "ram_primary":   "qwen2.5-coder:72b-instruct-q4_K_M"
  },
  "writing": {
    "gpu_primary":   "llama3.1:70b-instruct-q4_K_M",
    "gpu_secondary": "mistral:7b-instruct-q5_K_M",
    "ram_primary":   "llama3.1:70b-instruct-q4_K_M"
  },
  "general": {
    "gpu_primary":   "llama3.1:8b-instruct-q6_K",
    "gpu_secondary": "qwen2.5:14b-instruct-q5_K_M",
    "ram_primary":   "llama3.1:70b-instruct-q4_K_M"
  }
}
```

**Selection logic:** Start from `gpu_primary`. If the model's size fits in usable VRAM, use it. If not, try the next smaller quant of the same model. Repeat for each lane until the budget is filled. RAM lanes use BitNet or large Q4 models via Ollama CPU offload.

**If a selected model is not downloaded:** show a non-blocking progress indicator and start the swarm with what's already available while the rest downloads in background.

---

## Phase 5 — VRAM Guard (The Safety Net)

**What it does:** Monitors GPU memory pressure while the swarm is active and adjusts quietly to keep the system usable.

**Rules:**
- Poll available VRAM every 5 seconds (background Tokio task)
- If free VRAM drops below 600 MB → offload one GPU lane to RAM/CPU
- If free VRAM recovers above 1.5 GB for 30 seconds → silently restore

**User notification (non-blocking, bottom of screen):**
```
Managing resources to keep your system stable.
```

No action required. No alarm. The app absorbs the pressure and recovers on its own.

**Rust module:** `vram_guard.rs` — watch channel broadcasting `VramPressure` events to active swarm coordinator.

---

## Phase 6 — BitNet Support

**What it does:** Enables RAM-lane agents using 1-bit quantized models — the first path to multi-agent for users with no GPU or limited VRAM.

**BitNet models run entirely on CPU+RAM.** A machine with 32 GB RAM can run a 30B BitNet agent without touching the GPU. A machine with 96 GB RAM can run two or three simultaneously.

**Why this matters for Easy Button:** On a GPU-less machine, the headroom calc falls back entirely to RAM. Instead of showing an error, the button activates a CPU-native swarm from BitNet models. The user gets a real multi-agent experience on any hardware.

**Ollama handles BitNet inference.** Models are pulled via `ollama pull` using the standard model download manager. No separate runtime required.

---

## Phase 7 — Smart Download Manager

**What it does:** Downloads only the models needed, in the right order, without overwhelming the user's connection or disk.

**Rules:**
- GPU-lane model downloads first (user can start working soonest)
- RAM-lane models download in parallel while GPU lane warms up
- Max 2 concurrent downloads
- Progress shown inline: `Downloading... 2.1 GB / 4.8 GB`
- Resumable (Ollama handles this natively)
- Pre-flight disk check: if not enough free space, warn before starting

---

## Phase 8 — Quick Resume

**What it does:** On subsequent Easy Button presses, skips the question and offers to restore the last configuration in one click.

```
⚡ Resume last setup?   [ Yes ]  [ Change ]
```

If models are already downloaded and the hardware hasn't changed, the swarm is active in under 3 seconds.

---

## Implementation Order

| Gate | Deliverable |
|---|---|
| **Gate 1** | `scan_hardware()` Rust command + `SystemProfile` persisted to DB |
| **Gate 2** | Headroom calculation + model selection logic |
| **Gate 3** | Round button UI + single-question overlay in Chat and IDE |
| **Gate 4** | Auto-Swarm activation wired to existing swarm engine |
| **Gate 5** | VRAM Guard background monitor |
| **Gate 6** | BitNet model support + RAM-lane agent activation |
| **Gate 7** | Smart download manager with progress |
| **Gate 8** | Quick Resume |

---

## What the User Never Sees

- Q4 / Q5 / Q6 / Q8 / BitNet / quantization
- VRAM percentages or MB numbers
- Model file names or Ollama tags
- Download URLs or file sizes
- Thread counts, context windows, or batch sizes
- Tier names or configuration details

**What they see:** A round button. One question. A working swarm.

---

*Created: 2026-05-15 | Author: Doug Trier / Trier OS*
*Status: Planning — Gate 1 queued after v1.0.7 release*
