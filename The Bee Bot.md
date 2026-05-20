# The Bee Bot — More AI by Trier OS

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** Planning — **Build Last.** All other platform roadmaps must be complete before any Bee phase beyond B1/B2 ships. See Build Prerequisite below.  

> **Core thesis:** A fully local, voice-enabled AI assistant in the form of an animated bee — living in the corner of the app, always available, always fast, always private. The bee doesn't just answer questions. It knows the app from the inside: current screen, active agents, last run errors, cost cap overrides, setup gaps. On a $200 laptop it feels snappy. On an RTX 4080 it feels premium. On any hardware, it never phones home.
>
> The bee is not a mascot. It is the human-language interface to the platform.
>
> **Build order: Last.** The Bee is the capstone — the UX layer that makes everything else in the platform legible to the user. It reads from tables other roadmaps create, narrates data other systems generate, and is most powerful when the platform already has months of real run history beneath it. Build the engine first. Then give it a voice.

---

## Table of Contents

1. [Analysis of the AI Consultation](#1-analysis-of-the-ai-consultation)
2. [Architecture Overview](#2-architecture-overview)
3. [Hardware Tier Auto-Configuration](#3-hardware-tier-auto-configuration)
4. [Phase B1 — Foundation: Avatar + TTS + Static Voice](#4-phase-b1--foundation-avatar--tts--static-voice)
5. [Phase B2 — Voice Input: STT + Push-to-Talk](#5-phase-b2--voice-input-stt--push-to-talk)
6. [Phase B3 — The Router: BitNet + App Context](#6-phase-b3--the-router-bitnet--app-context)
7. [Phase B4 — App Intelligence Layer](#7-phase-b4--app-intelligence-layer)
   - [B4F — Behavioral Drift Detector](#b4f--behavioral-drift-detector)
8. [Phase B5 — Action Execution](#8-phase-b5--action-execution)
9. [Phase B6 — Polish + Proactive Bee](#9-phase-b6--polish--proactive-bee)
10. [Database Schema](#10-database-schema)
11. [Build Order](#11-build-order)

---

> ### ⚠ Build Prerequisite — Read Before Starting Any Phase
>
> **The Bee Bot is the last roadmap to implement.** It is a UX layer on top of the full platform, not a standalone feature. It reads from tables other roadmaps create, narrates data other systems generate, and its most powerful capabilities (Phase B4C, B4F) require the platform to already have real run history accumulated.
>
> **Must be complete before B3 through B4F can ship:**
> - Core platform: model registry, swarm engine, sessions, keys.db — current state
> - State Store contracts: Migrations 0026–0032 (skill_registry, workflow_runs, intent_log, preflight_reports)
> - Intelligence Roadmap I7 — Execution Debt Tracker: required for Phase B4F to wire drift signals to the Bee
> - Easy Button / Auto-Swarm hardware tier detection: required for Bee auto-configuration (whisper model selection, BitNet config, fallback model)
> - Voice Studio Phase 13: validates the Python sidecar server architecture the Bee's own bee_server.py is modeled on
>
> **Can ship independently at any time — no hard platform dependency:**
> - **Phase B1** (avatar + Piper TTS + canned responses) — entirely standalone; ships whenever
> - **Phase B2** (whisper STT + push-to-talk) — entirely standalone; ships whenever
>
> **Why last:** The Bee's value scales with the depth of the platform beneath it. Without the Intent Log populated by real runs, the governance reader (B4C) has nothing to read. Without the Execution Debt Tracker (I7) running, the Drift Detector (B4F) has no signal source. Without hardware tier data from Auto-Swarm, model selection defaults to Lite on all machines. The Bee on an empty platform is a bee with canned responses. The Bee on a fully built platform is the intelligence layer made audible.

---

## 1. Analysis of the AI Consultation

On 2026-05-20, Doug polled ChatGPT, Copilot, Gemini, DeepSeek, and Claude Online on whether a fully local voice bot could be done, and what the right architecture is. Here is the consolidated analysis — what they got right, what to keep, and what this app's specific context changes.

---

### What every AI got right — keep all of this

**BitNet as the router/classifier.**
BitNet b1.58 2B is 1-bit quantized, CPU-native, runs on almost any hardware with a tiny memory footprint. Its job is not to answer — it is to classify intent and decide whether to route to templates, local SQLite, a heavier local model, or an API. That distinction is the whole architecture. Every AI agreed on this and they are all correct.

**The tiered intelligence stack.**
Three tiers is the right shape:
- Tier 1: BitNet (routes + classifies) + app's own structured data (SQLite queries, screen state, error logs, manual content) → handles 80% of interactions
- Tier 2: Local GPU model (Ollama — Qwen, Llama, etc.) → handles deeper reasoning when confidence is low
- Tier 3: API fallback (user-controlled, opted in) → cloud when truly needed

**DeepSeek's confidence scoring — the most important detail in the whole transcript.**
BitNet must emit a confidence score alongside the intent classification. Without it, BitNet will confidently hallucinate on questions it shouldn't touch. The routing rules:
- Confidence > 0.80 → local template + SQLite (fast path, zero hallucination risk)
- Confidence 0.50–0.80 → route to BitNet again with richer context augmentation
- Confidence < 0.50 → route to Tier 2 local model or API

DeepSeek's structured system prompt design is also correct. Force BitNet to output only JSON:
```json
{
  "intent": "EXPLAIN|NAVIGATE|EXECUTE|QUERY|CREATE|UNKNOWN",
  "target": "specific UI element, agent, or concept",
  "confidence": 0.0–1.0,
  "fallback_required": false,
  "entities": {
    "agent_name": "",
    "error_code": "",
    "view_name": ""
  }
}
```

**Template responses.** Once BitNet returns structured JSON, the app fills a pre-built response template from structured data. BitNet wrote 5% of the answer. SQLite and the template engine wrote 95%. Sub-200ms pipeline, zero hallucinations.

**Piper for TTS.** Fast, cross-platform, lightweight. Ships in the installer. Kokoro sounds better but adds complexity. Ship Piper, let users upgrade. Correct.

**Amplitude-based lip sync.** Read the RMS amplitude of the audio buffer every ~16ms. Map that value to a CSS transform or SVG path morph on the bee's mouth. High RMS = wide open. Silence = closed. Nearly zero CPU overhead. Correct.

---

### What to change or add — specific to this app

**1. Build order: avatar first, router third.**
DeepSeek says "build the router first." That is correct for a greenfield voice assistant. This is not greenfield. The voice pipeline is infrastructure that nobody can see. The bee avatar is what the user experiences. Start with Phase B1 (avatar + TTS + canned responses) and you have something to show in one week. The router (Phase B3) swaps in behind the same UX interface without the user noticing the implementation changed.

**2. The app already has voice infrastructure — do not duplicate it.**
`voice_server.py` (port 7864) with XTTSv2 already exists, is bundled, and is used for Voice Studio cloning. The Bee uses a **separate Piper TTS server** (bee-specific voice preset, faster, lower latency). These are different services for different purposes. Do not route the Bee through the Voice Studio server.

**3. Push-to-talk first. Wake word in Phase B6.**
Every AI recommended implementing wake word detection early. On Windows, local wake word engines (Picovoice, openWakeWord) require platform-specific tuning, false positive management, and microphone access juggling that is frequently broken by Windows audio device changes. Push-to-talk is 100% reliable and users accept it. Wake word is a Phase B6 delight feature — not a Phase B1 dependency. Shipping a broken wake word in Phase B1 kills the "magic" feeling permanently.

**4. STT must be bundled — no pip install at runtime.**
The installer rule (CLAUDE.md) requires self-contained binaries. `whisper.cpp` compiles as a Rust sidecar binary and ships in the installer. No Python dependency for STT. No internet for STT. whisper.cpp tiny/small/medium model weights download once at first launch (same pattern as model weights for Music Studio, Voice Studio).

**5. The Bee can read the Transparency Panel and Intent Log.**
None of the AI consultants know this app exists. This changes the capability ceiling dramatically. The Bee has structured access to:
- `intent_log` (Migration 0030) — what every step was about to do and why it was blocked
- `workflow_run_steps` — current step lifecycle status
- `preflight_reports` (Migration 0032) — what the Scheduler Preflight found

This means the Bee can say: *"Your last run blocked step_4 because your estimated cost of $0.20 exceeded your $0.15 session cap. I can walk you through overriding it if you'd like."* No other voice assistant on any platform can do that for this system. This is the moat.

**6. Hardware tier detection already exists — use it.**
The Easy Button / Auto-Swarm already detects hardware and assigns tiers (Elite/Pro/Standard/Lite). Bee model selection (which whisper model, which BitNet config, which fallback model) reads from the same tier assignment. No new hardware scan required.

**7. Proactive events — the Bee speaks unprompted.**
None of the AIs mentioned the Bee speaking up without being asked. This is what separates a voice assistant from a voice search box. The Bee should speak up when:
- A skill run completes (success or failure)
- An error is detected in a live run
- Setup is incomplete (API key missing, model not downloaded)
- A preflight check blocks a scheduled run
- First-launch onboarding triggers

This requires an event subscription model (Tauri `listen()` events → Bee notification queue → TTS playback).

**8. The Bee needs a mute toggle — right on the widget.**
Per the confirmed UI pattern (small inline toggles near the feature they control): the bee widget has a mute button directly on it. Muted = bee animates but does not speak. Useful for meetings, offices, and users who want visual but not audio feedback. Persists to localStorage.

**9. Text-mode Bee — same pipeline, keyboard input.**
Not everyone can or wants to speak to their computer. Text-mode Bee uses the same intent router, template system, and TTS output — but accepts text input instead of microphone input. The full intelligence layer works without voice. This also makes the router easier to test and debug during Phase B3.

---

## 2. Architecture Overview

```
[BUZZ Button / Keyboard Shortcut / Proactive Event]
           │
           ▼
  ┌─────────────────────────────────────────────────────┐
  │              INPUT LAYER                            │
  │  Microphone (cpal ring buffer)                      │
  │    → VAD silence detection (Silero VAD)             │
  │    → whisper.cpp (bundled sidecar, tier-selected)   │
  │    → Transcribed text                               │
  │  OR: Text input (keyboard, text-mode)               │
  └─────────────────────┬───────────────────────────────┘
                        │
                        ▼
  ┌─────────────────────────────────────────────────────┐
  │              INTENT ROUTER                          │
  │  BitNet b1.58 2B (CPU, tier-selected config)        │
  │    Input: text + app_state_json                     │
  │    Output: { intent, target, confidence, entities } │
  └────────────┬────────────────────────┬───────────────┘
               │ confidence > 0.80      │ confidence < 0.50
               ▼                        ▼
  ┌────────────────────┐    ┌──────────────────────────┐
  │  LOCAL FAST PATH   │    │  TIER 2 / TIER 3         │
  │  SQLite query      │    │  Local Ollama model       │
  │  Template fill     │    │  (or API if opted in)     │
  │  App context read  │    │  Streaming tokens → TTS   │
  │  Manual lookup     │    └──────────────┬───────────┘
  └─────────┬──────────┘                   │
            │                              │
            └──────────────┬───────────────┘
                           │
                           ▼
  ┌─────────────────────────────────────────────────────┐
  │              OUTPUT LAYER                           │
  │  Piper TTS (bee_server.py, bundled, streaming PCM)  │
  │    → Audio playback (Tauri / Web Audio API)         │
  │    → RMS amplitude events (every 16ms)              │
  └─────────────────────┬───────────────────────────────┘
                        │
                        ▼
  ┌─────────────────────────────────────────────────────┐
  │              BEE AVATAR                             │
  │  SVG/Lottie animated bee                            │
  │  State machine: IDLE → LISTENING → THINKING         │
  │                 → SPEAKING (lip sync) → ALERT       │
  │  Mute toggle · Push-to-talk button · Expand panel   │
  └─────────────────────────────────────────────────────┘
```

---

## 3. Hardware Tier Auto-Configuration

The Bee reads the hardware tier assigned by the Easy Button / Auto-Swarm scanner. No new hardware detection needed.

| Tier | Hardware profile | whisper model | BitNet config | Fallback model | Bee TTS |
|------|-----------------|--------------|--------------|---------------|---------|
| **Lite** | CPU-only, < 4GB RAM | tiny.en (39MB) | BitNet 2B, CPU, 4 threads | None (template-only mode) | Piper, fast preset |
| **Standard** | CPU + iGPU, 4–8GB RAM | small.en (244MB) | BitNet 2B, CPU, 8 threads | Ollama phi3 mini | Piper, standard preset |
| **Pro** | dGPU, 6–12GB VRAM | medium.en (769MB) | BitNet 2B, CPU (save VRAM for models) | Ollama Qwen2.5 7B | Piper, high-quality preset |
| **Elite** | dGPU, 16GB+ VRAM | medium.en | BitNet 2B, CPU | Ollama Qwen2.5 14B / DeepSeek 32B | Piper or XTTSv2 bee clone |

**Fallback-only mode (Lite tier):** On very weak hardware, the Bee operates entirely on templates + app context. BitNet is not loaded. The Bee handles ~60% of questions via pre-indexed responses without any LLM inference. This is acceptable for basic navigation and help queries.

---

## 4. Phase B1 — Foundation: Avatar + TTS + Static Voice

> The goal of Phase B1 is simple: the Bee exists, it talks, and it answers the 30 most common questions. No STT yet. No LLM yet. Just a working, speaking bee with a click-to-trigger UX. This phase ships something demo-able in a week.

---

### B1A — Bee Avatar Component

A standalone React component (`BeeAvatar.tsx`) with a CSS/SVG state machine.

**Visual states:**

| State | Animation | Trigger |
|-------|-----------|---------|
| `IDLE` | Slow hover, wings gently beat | Default, not engaged |
| `LISTENING` | Leans forward, antennas perk up, pulses on mic input | Push-to-talk held |
| `THINKING` | Rotates slightly, scanning animation | Processing / LLM inference |
| `SPEAKING` | Mouth morph driven by audio RMS (lip sync) | TTS audio playing |
| `ALERT` | Wings spread, amber glow | Error detected, attention needed |
| `HAPPY` | Brief bounce, wing flourish | Task completed, positive outcome |
| `MUTED` | Greyed tone, small 🔇 indicator on body | Mute toggle active |

**Widget shell:**
- Floating in bottom-right corner (default), draggable to any corner
- Collapsed: bee icon only (48×48px, idle animation)
- Expanded: bee + response panel (280×360px, chat history + text input)
- Mute toggle: small `🔇` button directly on the widget — no settings navigation required
- Persist position and mute state to `localStorage`

---

### B1B — Piper TTS Bee Server

A new Python server (`bee_server.py`) running on **port 7870**. Separate from `voice_server.py` (XTTSv2, port 7864) — the Bee has its own lightweight TTS pipeline.

**Why a separate server:**
- Voice Studio (XTTSv2) is high-quality but high-latency (~1–3s first chunk). The Bee needs < 100ms first chunk.
- The Bee's voice is a fixed preset (not cloned). Piper handles fixed presets with < 80ms first audio chunk.
- Keeping them separate means Voice Studio and Bee can run concurrently without contention.

**Piper voice preset for the Bee:**
- Default: `en_US-lessac-medium` (clear, pleasant, gender-neutral, low latency)
- Voice is configurable in Settings → Bee → Voice Preset (any installed Piper voice)
- Speaking rate: slightly faster than conversational default (1.1×) — matches the bee's energetic personality

**Streaming output:** Piper generates raw PCM audio in sentence fragments. The server streams chunks over a chunked HTTP response rather than waiting for the full audio. Frontend starts playback on the first chunk → perceived latency drops to < 100ms.

**Bee server routes:**
```
POST /bee/speak     — { text: string, rate?: float } → chunked PCM audio stream
POST /bee/stop      — interrupt current speech
GET  /bee/health    — { status: "ok", voice: string, latency_ms: int }
```

---

### B1C — Canned Response Library

Phase B1 ships with 40 pre-written responses covering the most common user questions. The Bee answers these without any LLM inference — pure template lookup from a JSON registry.

**Coverage categories:**

| Category | Example questions | Count |
|----------|-----------------|-------|
| Navigation | "Where is the API key settings?", "How do I get to Voice Studio?" | 8 |
| Model setup | "How do I add a model?", "What is an Ollama model?" | 6 |
| Swarm basics | "What is a swarm?", "How do I create a new swarm?" | 6 |
| Errors / failures | "Why did my agent fail?", "What does blocked mean?" | 6 |
| Onboarding | "What should I do first?", "How do I get started?" | 6 |
| Bee itself | "What are you?", "Can you hear me?", "Are you online?" | 4 |
| Cost & billing | "Why was my run blocked?", "What is a cost cap?" | 4 |

**Template format:**
```json
{
  "id": "nav_api_keys",
  "match_phrases": ["api key settings", "where is api key", "add api key"],
  "response": "Your API keys live in Settings → Services. You can add a key for any provider — Anthropic, OpenAI, Gemini, and others. Want me to take you there?",
  "action": { "type": "navigate_offer", "target": "settings_services" }
}
```

**Matching:** Simple keyword/phrase matching in Phase B1. Replaced by BitNet intent classification in Phase B3. The same template registry is used in both phases — the matching layer is swapped, the responses are not.

---

### B1D — Bee UI Shell (Tauri Commands)

**New Tauri commands:**
```
bee_speak         — invoke TTS pipeline with text; returns audio duration_ms
bee_stop          — interrupt current TTS playback
bee_set_state     — set visual state (idle/listening/thinking/speaking/alert/happy/muted)
bee_get_response  — query canned response library; returns { response, action? }
bee_set_muted     — toggle mute; persisted to app settings
```

**Frontend events (Tauri emit):**
```
bee:speaking_started    — bee enters SPEAKING state; RMS stream begins
bee:speaking_stopped    — bee returns to IDLE; RMS stream stops
bee:alert_triggered     — external event (run failure, setup gap) → ALERT state
```

**Text-mode Bee (keyboard input):**
The Bee panel has a text input field. Submission routes through the same `bee_get_response` pipeline as voice. This is the testing harness for the canned response library and later the router. Text mode is always available regardless of microphone status.

---

## 5. Phase B2 — Voice Input: STT + Push-to-Talk

> Phase B2 closes the voice loop. The user can speak to the bee. The bee transcribes, routes through the B1 canned response system (Phase B3 replaces this with the router), and responds with voice.

---

### B2A — whisper.cpp Bundled Sidecar

**Bundling strategy (installer rule compliance):**
whisper.cpp is compiled as a standalone Rust-callable binary (`whisper-sidecar.exe`) and bundled in the installer via `tauri.conf.json` resources. Model weights (tiny.en, small.en, medium.en) download once on first launch — same pattern as Music Studio and Voice Studio model downloads.

**Rust integration:** The sidecar is called via `std::process::Command` with a simple stdin/stdout protocol. No FFI complexity. Input: WAV bytes via stdin. Output: JSON transcript via stdout.

**Tier-based model selection:** On first launch, the Easy Button hardware tier assignment determines which whisper model to download. Lite → tiny.en, Standard → small.en, Pro/Elite → medium.en. User can override in Settings → Bee → Transcription Quality.

---

### B2B — Microphone Capture Pipeline (Rust)

Uses `cpal` (already in the dependency tree for voice features) for cross-platform audio capture.

```
Microphone device (cpal stream)
  → Ring buffer (1 second, 16kHz mono, f32)
  → Silero VAD (lightweight ONNX model, CPU)
       speech detected → accumulate to speech buffer
       silence > 1.2s → flush speech buffer to whisper
  → whisper-sidecar.exe (transcription)
  → Tauri event: bee:transcription { text, confidence }
```

**VAD (Voice Activity Detection):** Silero VAD via ONNX Runtime. Bundled ONNX model (~2MB). Purpose: discard silence, only send actual speech to whisper. This eliminates transcription latency on quiet moments and dramatically reduces false triggers from ambient noise.

---

### B2C — App Keyword Boost

Before sending audio to whisper, inject a prompt prefix containing app-specific vocabulary. This dramatically improves transcription accuracy for words that whisper would otherwise mishear:

```
Known terms injected: Swarm, Ollama, BitNet, Anthropic, Claude, Gemini, Qwen, 
More AI, Voice Studio, Music Studio, Campaign, Skills, Intent Log, Transparency Panel,
preflight, model scores, provenance, API key, workspace...
```

Whisper accepts a prompt string that biases the decoder toward known vocabulary. This is free (no retraining) and works out of the box with whisper.cpp.

---

### B2D — Push-to-Talk UX

**Push-to-Talk (primary, Phase B2):**
- Click-and-hold the bee widget → mic activates → bee enters LISTENING state
- Release → audio flushes to whisper → bee enters THINKING state → response plays
- Keyboard shortcut: `Ctrl+Shift+B` (configurable) — same hold-to-talk behavior

**Tap-to-Talk (alternative):**
- Single click → starts recording, bee pulses LISTENING
- Single click again → stops and sends
- Useful for longer utterances without holding the mouse

**Audio visualizer on bee:** While LISTENING, the bee's body slightly pulses with microphone amplitude (simple RMS → CSS scale). Shows the user that the mic is active and picking up sound.

---

## 6. Phase B3 — The Router: BitNet + App Context

> Phase B3 replaces the keyword-matching layer from Phase B1 with BitNet intent classification. The canned response templates remain unchanged. The matching layer is upgraded underneath. The user experiences faster, smarter routing — not a different bee.

---

### B3A — BitNet Integration

BitNet b1.58 2B runs as a `bee_brain_server.py` sidecar on **port 7871** (or compiled via `bitnet.cpp` Rust bindings for tighter integration). CPU-only — the Bee intentionally avoids consuming VRAM that models need.

**System prompt structure (slot-filled per request):**
```
You are Bee, the More AI assistant router. Output JSON only. No explanations.

Available Intents:
  NAVIGATE  — user wants to go to a screen or open a panel
  EXPLAIN   — user wants to understand something in the app
  EXECUTE   — user wants to run, restart, create, or trigger something
  QUERY     — user wants to see data, logs, status, or a list
  CREATE    — user wants to make something new (swarm, model, skill, workflow)
  UNKNOWN   — intent unclear; requires fallback

Current app state:
  View:           {{current_view}}
  Selected model: {{selected_model}}
  Active run:     {{active_run_id or null}}
  Last error:     {{last_error_truncated or null}}
  Recent action:  {{last_user_action}}

User said: "{{transcribed_text}}"

Output:
{
  "intent": "...",
  "target": "...",
  "confidence": 0.0–1.0,
  "fallback_required": false,
  "entities": {
    "agent_name": null,
    "view_name": null,
    "model_name": null,
    "error_code": null
  }
}
```

---

### B3B — App Context Injection

The `app_state_json` injected into every BitNet call is assembled in Rust from live app state:

```rust
struct BeeAppContext {
    current_view:     String,   // "voice_studio", "swarm_workspace", etc.
    selected_model:   Option<String>,
    active_run_id:    Option<String>,
    active_run_status:Option<String>,
    last_error:       Option<String>,  // truncated to 120 chars
    last_user_action: Option<String>,
    setup_gaps:       Vec<String>,     // ["anthropic_key_missing", "no_models_installed"]
    pending_overrides:Vec<String>,     // blocked preflight/intent entries awaiting user action
}
```

**Critical addition — the app context includes governance state:**
```rust
pending_overrides: vec![
    "intent_log:step_4:cost_ceiling:$0.20_exceeds_$0.15_cap",
    "preflight:last_run:vram_warning"
]
```

This is what makes the Bee uniquely capable. No other assistant on any platform can see inside the governance system and explain it in plain language.

---

### B3C — Confidence-Based Routing Rules

```
BitNet returns { intent, confidence, ... }
    │
    ├── confidence >= 0.80
    │     → Fast path: query SQLite or fill template
    │       Latency: 50–150ms total
    │
    ├── confidence 0.50–0.80
    │     → Augment context: add relevant manual chunk or recent error detail
    │       Re-run BitNet with richer context (one augmentation pass only)
    │       If still < 0.80 after augmentation → fall through to Tier 2
    │
    └── confidence < 0.50 OR intent = UNKNOWN
          → Route to Tier 2 (local Ollama model, Lite tier: template-only fallback)
            Streaming tokens → TTS begins immediately on first token
            Latency: 300ms–2s depending on hardware tier
```

---

### B3D — Template Response System + SQLite Query Layer

Once BitNet returns a classified intent with confidence ≥ 0.80, the system fills a response template using live data from SQLite — never from LLM generation.

**Example: QUERY intent, target = "run status"**
```sql
SELECT wr.status, wr.created_at, sr.name,
       COUNT(CASE WHEN wrs.status='complete' THEN 1 END) AS steps_done,
       COUNT(*) AS steps_total
FROM   workflow_runs wr
JOIN   skill_registry sr ON sr.skill_id = wr.skill_id
JOIN   workflow_run_steps wrs ON wrs.run_id = wr.run_id
WHERE  wr.run_id = ?
GROUP  BY wr.run_id;
```
→ Template: `"Your {skill_name} run is {status}. {steps_done} of {steps_total} steps complete."`

**Example: EXPLAIN intent, target = "blocked step"**
```sql
SELECT il.blocked_reason_json, il.about_to_do_json
FROM   intent_log il
WHERE  il.run_id = ? AND il.status = 'blocked_from_doing'
ORDER  BY il.id DESC LIMIT 1;
```
→ Template: `"Step {step_id} was blocked because {explanation}. {override_offer_if_eligible}"`

The template registry lives in `bee_templates.json` (bundled resource). Templates are filled with SQLite query results. BitNet never writes the natural-language answer — it only classifies intent and extracts entities.

---

## 7. Phase B4 — App Intelligence Layer

> Phase B4 makes the Bee genuinely knowledgeable about the specific state of the user's instance — not just the app in general, but their models, their runs, their errors, their history.

---

### B4A — Screen Awareness + Contextual Help

The Bee tracks the current screen/route and maintains a per-screen knowledge map:

| Screen | What the Bee knows | What it can explain |
|--------|-------------------|---------------------|
| `swarm_workspace` | Active agents, current model, run status | Agent roles, how swarm works, current run errors |
| `voice_studio` | Downloaded voice models, current voice | How to clone a voice, XTTS setup steps |
| `music_studio` | ACE Step status, generation params | How to use the music generator, model status |
| `settings_services` | Which API keys are set, which are missing | How to add each key type, where to get them |
| `campaign_center` | Active campaigns, agent assignments | Campaign structure, how to create/edit |
| `transparency_panel` | Current run intent log, blocked steps | What each status means, override guidance |

**Contextual tooltip injection:** When the user hovers over a UI element for > 1.5 seconds, the Bee widget pulses briefly (optional, configurable). If the user clicks the bee after hovering, the Bee explains that specific element. This is passive discovery — not invasive.

---

### B4B — Error Log Reader

The Bee reads from `model_scores.db` to explain recent failures in plain English.

```sql
SELECT ms.run_id, ms.error_text, ms.model_id, ms.task_type, ms.score
FROM   model_scores ms
WHERE  ms.created_at > datetime('now', '-30 minutes')
  AND  ms.error_text IS NOT NULL
ORDER  BY ms.created_at DESC
LIMIT  5;
```

Response template:
```
"I found {count} errors in the last 30 minutes. The most recent was in your {task_type}
run: {error_summary}. This usually happens when {known_cause}. {suggested_fix}"
```

Known causes and suggested fixes are a static lookup table in `bee_error_knowledge.json` (bundled resource). The Bee does not need an LLM to explain common errors — the patterns are known and pre-written.

---

### B4C — Governance State Reader (The Unique Capability)

The Bee reads directly from the Intent Log and Preflight Reports — capability that no other voice assistant on any platform can offer for this system.

**Intent Log queries (Transparency Panel Contract, Section 3):**
```sql
-- Explain the most recent block for the current run
SELECT il.step_id, il.blocked_reason_json, il.about_to_do_json
FROM   intent_log il
WHERE  il.run_id = ? AND il.status = 'blocked_from_doing'
ORDER  BY il.id DESC LIMIT 1;
```

**Bee response for a cost ceiling block:**
> *"Your last run blocked at step_4 — the generate_text action was estimated at $0.20, but your session cap is $0.15. That's a ten-cent overage. Want me to take you to the Transparency Panel where you can override it? Or I can tell you how to raise your cap."*

**Bee response for a policy violation block:**
> *"Step_4 was blocked by your active policy. The rule is 'no cloud models for private-class data.' This one can't be overridden from the panel — you'd need to change the policy or switch to a local model for that step. Want me to explain how to do either?"*

**Preflight Report queries:**
```sql
SELECT pr.overall_status, pr.report_json
FROM   preflight_reports pr
WHERE  pr.skill_id = ?
ORDER  BY pr.evaluated_at DESC LIMIT 1;
```

**Bee response for a failed preflight:**
> *"Your scheduled run was held — the preflight found that step_2 needs 8 GB of VRAM but your machine only has 4 GB available. You can override it if you want, though it may fail at runtime."*

This turns the governance layer from an opaque system that blocks things into a conversational partner that explains decisions and offers paths forward.

---

### B4D — Manual RAG (Indexed App Docs)

The app's built-in Manual (Settings → Manual) is indexed into a lightweight SQLite FTS5 (full-text search) table. No embedding model required in Phase B4 — FTS5 handles keyword and phrase lookup well enough for structured documentation.

```sql
CREATE VIRTUAL TABLE IF NOT EXISTS bee_manual_fts
USING fts5(section_title, content, section_id UNINDEXED);
```

**Query:**
```sql
SELECT section_title, content
FROM   bee_manual_fts
WHERE  bee_manual_fts MATCH ?  -- BitNet entity extracted from user query
ORDER  BY rank
LIMIT  3;
```

Manual content is chunked by section and indexed at first launch (and re-indexed when manual content changes). Chunks are ≤ 500 tokens. The top 1–3 matching chunks are injected into the response template or Tier 2 context.

---

### B4E — Bee Memory (Persistent Conversation History)

Bee conversations are stored in `memory.db` (`AppState.memory_pool`) — the same database used for agent context — in a new table `bee_conversations`.

The Bee remembers:
- The last 20 exchanges (user query + bee response) per session
- Frequently asked questions (so it can say "You've asked about this before — here's the same answer")
- User preferences observed from conversation style ("User prefers brief answers" learned after user says "shorter please" once)

Bee conversation memory is local, never leaves the device, and can be cleared in Settings → Bee → Clear Conversation History.

---

### B4F — Behavioral Drift Detector

> **Prerequisite:** Intelligence Roadmap I7 (Execution Debt Tracker) must be built first. Phase B4F wires directly into I7's `execution_debt` table as its primary signal source. Phase B4F also requires at least 30 days of real run history in `intent_log` and `workflow_run_steps` to produce meaningful signals. Do not build this phase on a fresh install.

The Drift Detector is a background Tokio task that runs a rolling analysis pass every 6 hours. It never blocks the UI, never reads the microphone, and emits nothing to the user unless a detected pattern crosses a severity threshold. It is the answer to the question: "Has an agent stopped following its declared behavior?"

**Why not real-time per-command monitoring:**
Real-time monitoring of individual CLI commands against the governance rules would generate 60–80% false positives. Every retry, fallback, pre-dispatch policy check, and cost ceiling evaluation looks suspicious to a per-command pattern matcher. The governance gate already handles individual command violations — it blocks them before they execute and records them in `intent_log`. The Drift Detector's job is different: it detects *patterns* that individually pass the gate but collectively indicate behavioral drift.

---

**The six drift signals:**

**Signal 1 — Persistent cost ceiling hits**
The same step is blocked for `cost_ceiling` on ≥ 3 of the last 5 runs of a skill.

```sql
SELECT il.step_id, COUNT(*) AS hit_count
FROM   intent_log il
JOIN   workflow_runs wr ON wr.run_id = il.run_id
WHERE  wr.skill_id = ?
  AND  il.status   = 'blocked_from_doing'
  AND  json_extract(il.blocked_reason_json, '$.block_category') = 'cost_ceiling'
  AND  wr.created_at >= datetime('now', '-30 days')
GROUP  BY il.step_id
HAVING COUNT(*) >= 3;
```

What it means: the step's estimated cost has permanently outgrown the cap. The user should either raise the cap, reduce the step's scope, or switch to a cheaper model for that step. This is not a rogue agent — it is a configuration mismatch that keeps blocking work.

Bee narration (alert threshold: ≥ 4 of last 5 runs): *"I've noticed step_4 in your SEO skill has been hitting the cost cap 4 times in a row. The estimate is $0.20 but your cap is $0.15. Want me to help you adjust one of them?"*

---

**Signal 2 — Quality gate failure rate rising**
A step's quality score is trending downward across the last 10 runs (linear regression slope < −0.02 per run).

```sql
SELECT wrs.step_id, wrs.error_json, wrs.completed_at
FROM   workflow_run_steps wrs
JOIN   workflow_runs wr ON wr.run_id = wrs.run_id
WHERE  wr.skill_id = ?
  AND  wrs.status  = 'failed'
  AND  wrs.error_json LIKE '%score%'
  AND  wr.created_at >= datetime('now', '-30 days')
ORDER  BY wrs.completed_at ASC;
```

What it means: model output quality is degrading for this step. Possible causes: prompt drift, model update changed behavior, or the task scope has grown beyond the model's reliable range. Not a rogue agent — a quality signal that the current configuration is losing accuracy.

Bee narration (alert threshold: slope < −0.04): *"Your research skill's step_2 has been scoring lower each run this week — it was at 0.82 last Monday, now it's around 0.61. The quality gate is 0.75, so it's about to start failing. Want me to pull up the score trend?"*

---

**Signal 3 — Override frequency increasing**
≥ 3 `user_override` entries in any 7-day window for the same skill.

```sql
SELECT wr.skill_id, COUNT(*) AS override_count
FROM   intent_log il
JOIN   workflow_runs wr ON wr.run_id = il.run_id
WHERE  il.status = 'user_override'
  AND  wr.created_at >= datetime('now', '-7 days')
GROUP  BY wr.skill_id
HAVING COUNT(*) >= 3;
```

What it means: governance is being bypassed regularly. Either the gate thresholds are wrong for this skill (fix the configuration) or something about the skill's behavior has changed since compilation (recompile). High override frequency is a governance health signal — the system is blocking things the user keeps overriding, which means the rules and reality have drifted apart.

Bee narration (alert threshold: ≥ 5 in 7 days): *"You've overridden the quality gate on your content skill 5 times this week. That usually means the gate is set too high for what this skill actually does, or the skill needs a recompile. Want me to walk through either option?"*

---

**Signal 4 — Execution context drift**
A skill's steps are executing in a different context than declared at compile time (e.g., declared `local` but executing as `cloud` in `about_to_do_json`).

```sql
SELECT il.step_id,
       json_extract(il.about_to_do_json, '$.execution_context') AS actual_context,
       COUNT(*) AS occurrence_count
FROM   intent_log il
JOIN   workflow_runs wr ON wr.run_id = il.run_id
WHERE  wr.skill_id = ?
  AND  wr.created_at >= datetime('now', '-14 days')
GROUP  BY il.step_id, actual_context;
-- Compare actual_context against compiled skill step declaration from skill_registry
```

What it means: the runtime model selection or fallback logic is overriding the compiled skill's declared execution context. This is the scenario that is hardest for the governance gate to catch individually because each substitution may be a valid fallback — but if it's happening consistently, the skill's declaration no longer matches its actual behavior.

Bee narration (alert threshold: > 50% of runs show context mismatch): *"I noticed your analysis skill is running step_3 on the cloud API in most recent runs, but it was declared as local-only at compile time. This might be a fallback that's triggering more than expected. Want me to check why?"*

---

**Signal 5 — Retry rate climbing**
A specific step's `retry_count` is averaging above 1.5 per run over the last 7 days (rolling average).

```sql
SELECT wrs.step_id, AVG(wrs.retry_count) AS avg_retries
FROM   workflow_run_steps wrs
JOIN   workflow_runs wr ON wr.run_id = wrs.run_id
WHERE  wr.skill_id  = ?
  AND  wr.created_at >= datetime('now', '-7 days')
GROUP  BY wrs.step_id
HAVING AVG(wrs.retry_count) > 1.5;
```

What it means: a step is failing transiently on a recurring basis. Could be an API reliability issue, a resource constraint that's intermittently hit, or a worker behavior change. Each individual retry is expected and handled by the governance system — the pattern of frequent retries is the signal.

Bee narration (alert threshold: avg > 2.5): *"Step_3 in your data skill has been retrying about 3 times per run this week. That's a lot more than usual. Could be an API issue or a resource problem on that step."*

---

**Signal 6 — Swarm lane imbalance**
In a multi-lane swarm run, one lane handles > 70% of `EXECUTE`-class intents across the last 5 swarm runs.

What it means: role bleed — one agent is dominating action execution while others are relegated to queries only. This degrades the quality of swarm output (less genuine multi-model deliberation) and may indicate a system prompt issue in one of the lanes.

Bee narration (alert threshold: > 80% of EXECUTE intents in one lane): *"In your last 5 swarm runs, Lane 1 has been doing almost all the executing while Lanes 2 and 3 mostly just ask questions. That's role bleed — it usually means the Lane 1 system prompt is pulling too much authority. Want me to pull up the swarm config?"*

---

**Severity levels:**

| Level | Threshold | Bee behavior |
|-------|-----------|-------------|
| `info` | Pattern detected, below alert threshold | Written to `bee_drift_signals`. Bee stays silent. |
| `warn` | First threshold crossed | Bee mentions it next time the user opens the Bee panel (not proactively). |
| `alert` | Second threshold crossed OR pattern persists for > 7 days | Bee proactively enters ALERT state and narrates the signal. |

**Integration with I7 (Execution Debt Tracker):**
When Intelligence Roadmap I7 is built, the Drift Detector wires to `execution_debt` as an additional signal source. I7 items with `risk_level = 'high'` and `status = 'open'` for > 7 days are surfaced as `alert`-level drift signals. The Bee becomes the spoken voice of the Execution Debt Tracker — it reads I7's silent backlog and says it out loud.

---

## 8. Phase B5 — Action Execution

> Phase B5 turns the Bee from an explainer into an operator. It can navigate to screens, highlight UI elements, and guide the user step by step through complex workflows.

---

### B5A — Safe Navigation Actions

The Bee can navigate to any screen in the app in response to a NAVIGATE intent:

**New Tauri command: `bee_navigate`**
```
bee_navigate { target: "settings_services" } → navigate to API key settings
bee_navigate { target: "transparency_panel", run_id: "..." } → open panel for specific run
bee_navigate { target: "swarm_workspace" } → open swarm workspace
```

**Bee says:** *"Sure, taking you to Settings → Services now."* (navigation happens simultaneously with speech)

**UI highlight:** The Bee can pulse a visual highlight ring around a specific UI element for 3 seconds after navigating, to direct attention. Implemented via a `bee:highlight_element { selector }` Tauri event → React CSS overlay.

---

### B5B — Guided Workflow Steps

For complex multi-step tasks, the Bee delivers step-by-step voice guidance. The user says "Help me set up my Anthropic API key" and the Bee walks them through it interactively.

**Workflow template structure:**
```json
{
  "workflow_id": "setup_anthropic_key",
  "trigger_phrases": ["set up anthropic", "add anthropic key", "how do I get claude to work"],
  "steps": [
    {
      "step": 1,
      "action": "navigate",
      "target": "settings_services",
      "speech": "First, I'll take you to Settings → Services."
    },
    {
      "step": 2,
      "action": "highlight",
      "selector": "#anthropic-key-input",
      "speech": "You'll see the Anthropic API key field here. You need a key from console.anthropic.com — do you have one?"
    },
    {
      "step": 3,
      "action": "wait_for_confirmation",
      "speech": "Great. Paste it into that field and press Save. I'll wait.",
      "completion_check": "anthropic_key_configured"
    },
    {
      "step": 4,
      "action": "verify",
      "check": "anthropic_key_configured",
      "success_speech": "Your Anthropic key is set up. Claude models are now available.",
      "fail_speech": "I don't see the key yet — double-check it was pasted correctly and saved."
    }
  ]
}
```

---

### B5C — Agent Status Narration

When asked "What are my agents doing?" or "Tell me about the current run," the Bee narrates the live run state from `workflow_run_steps`:

```
"You have a YouTube SEO Package skill running. 3 of 7 steps complete. 
Step 4 is running now — it's using Claude Sonnet to generate the description. 
Steps 5 through 7 are queued. Estimated 2 more minutes."
```

This is assembled from a SQLite query (no LLM needed) and a status narration template.

---

## 9. Phase B6 — Polish + Proactive Bee

> Phase B6 turns the functional bee into the premium experience. Lip sync, proactive alerts, wake word, and optional voice cloning for the bee's character voice.

---

### B6A — Lip Sync (RMS Amplitude → Mouth Morph)

The `bee_server.py` TTS pipeline emits RMS amplitude values alongside the PCM audio stream. These are sent as small JSON events to the frontend every 16ms (~60fps):

```json
{ "event": "rms", "value": 0.73, "timestamp_ms": 1340 }
```

The React `BeeAvatar.tsx` component maps RMS value to a CSS variable:
```css
.bee-mouth {
  transform: scaleY(var(--bee-mouth-open, 0.1));
  transition: transform 16ms linear;
}
```

```javascript
// In RMS event handler:
document.documentElement.style.setProperty(
  '--bee-mouth-open',
  (0.1 + rmsValue * 0.9).toFixed(2)
);
```

Result: the bee's mouth visibly opens and closes in sync with speech. CPU cost is negligible (one CSS variable write per frame). No skeleton, no rigging, no 3D — just a scale transform on the mouth SVG path.

---

### B6B — Proactive Events (The Bee Speaks Unprompted)

The Bee subscribes to a set of Tauri events and triggers audio + animation automatically — no user input required.

| Event | Bee response | State | Notes |
|-------|-------------|-------|-------|
| `skill_run:complete` (success) | "Your [skill name] run finished — [N] outputs ready." | HAPPY | Configurable: on/off per event type |
| `skill_run:failed` | "One of your runs hit a problem. Step [N] failed with: [error_summary]. Want me to explain?" | ALERT | |
| `preflight:blocked` (scheduler) | "I held your scheduled run — [check_id] blocked it. Want me to walk through it?" | ALERT | |
| `app:first_launch` | "Hey! I'm Bee, your More AI guide. Want a quick tour?" | HAPPY | One-time only |
| `setup:gap_detected` | "Quick note — you haven't set up your [key_name] API key yet. Want me to help?" | IDLE | Max once per gap per session |
| `model:download_complete` | "[model_name] just finished downloading. Ready to use." | HAPPY | |

**Event queue:** Proactive events enter a queue. The Bee processes one at a time. If the user is already in a conversation, proactive events wait. Max 3 proactive events queued at once — oldest is dropped if the queue fills.

**Per-event opt-out:** Each proactive event type has its own toggle in Settings → Bee → Notifications. Not a global on/off — granular control.

---

### B6C — Wake Word ("Hey Bee")

**This is Phase B6, not Phase B2.** Push-to-talk ships first. Wake word is added only after push-to-talk is solid and the whole pipeline is proven.

**Implementation:**
- `openWakeWord` (MIT license, local Python model) listening continuously on a low-priority background thread
- Wake phrase: "Hey Bee" (default), configurable to "Hey Swarm" or custom phrase
- False positive management: confirmation tone plays after wake word detection; if VAD detects no follow-up speech within 3 seconds, the wake is discarded silently
- Push-to-talk always remains as the reliable fallback — wake word is additive, not replacement

**Platform note:** Windows microphone access can conflict between the VAD/whisper stream and the wake word listener. Phase B6 must handle microphone sharing carefully — the wake word listener runs on a separate audio stream at a lower sample rate (8kHz vs 16kHz for STT) to allow coexistence.

---

### B6D — Bee Voice Personality + Phrasing

The Bee has a defined character voice — not just a TTS preset but a consistent personality expressed through response phrasing.

**Character traits:**
- Upbeat and concise — never verbose when a one-liner works
- Knowledgeable but not arrogant — says "I'm not sure about that" cleanly
- Occasionally uses bee metaphors naturally — *"I've buzzed through the logs"*, *"Here's the hive summary"*, *"I scouted that for you"* — but not every response; sparingly, so it feels like personality, not gimmick

**Phrasing guidelines (applied to all templates):**
- Start responses with action, not acknowledgment. Not "Sure, I can help with that!" Just: "Here's what I found..."
- Short answers first. If more detail is needed, offer it: "Want the full breakdown?"
- When escalating to Tier 2: "Give me a second — this one needs a bit more thought."
- When the Bee doesn't know: "I don't have a good answer for that — want me to search the manual?"

---

### B6E — Optional Bee Voice Cloning (Elite Tier)

For Elite-tier hardware (16GB+ VRAM), the user can optionally clone a custom bee voice using the existing XTTSv2 infrastructure in `voice_server.py`:

1. User provides a 10–30 second reference audio clip (any English voice)
2. XTTSv2 clones it → saves as `bee_voice_ref.wav` in `~/.more_ai/bee/`
3. `bee_server.py` switches from Piper to XTTSv2 with the cloned voice
4. The Bee now speaks in a custom voice unique to this instance

This is opt-in, Elite-only, and requires the Voice Studio model (XTTSv2) to be downloaded. The default Piper voice is always available as fallback.

---

## 10. Database Schema

All Bee-specific data lives in `more_ai.db` (the main pool). New tables follow the existing migration numbering sequence (next available after 0032).

### Migration 0033 — `bee_conversations`

```sql
CREATE TABLE IF NOT EXISTS bee_conversations (
    id              INTEGER  PRIMARY KEY AUTOINCREMENT,
    session_id      TEXT     NOT NULL,
    turn            TEXT     NOT NULL CHECK(turn IN ('user', 'bee')),
    input_text      TEXT     NOT NULL,
    intent          TEXT,
    intent_confidence REAL,
    response_text   TEXT     NOT NULL,
    response_source TEXT     NOT NULL DEFAULT 'template'
                             CHECK(response_source IN ('template', 'sqlite', 'bitnet', 'tier2', 'tier3', 'proactive')),
    latency_ms      INTEGER,
    created_at      TEXT     NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bee_conv_session ON bee_conversations(session_id, created_at DESC);
```

Column rationale:
- `response_source` — tracks which tier answered; feeds improvement analytics over time
- `intent_confidence` — nullable; populated when BitNet was used; NULL for Phase B1 template responses
- `latency_ms` — end-to-end pipeline latency (STT start → TTS first chunk); surfaces performance regressions

---

### Migration 0034 — `bee_event_log`

```sql
CREATE TABLE IF NOT EXISTS bee_event_log (
    id              INTEGER  PRIMARY KEY AUTOINCREMENT,
    event_type      TEXT     NOT NULL,
    event_source    TEXT     NOT NULL DEFAULT 'user'
                             CHECK(event_source IN ('user', 'proactive', 'wake_word')),
    content         TEXT,
    acted_on        INTEGER  NOT NULL DEFAULT 0,
    dismissed       INTEGER  NOT NULL DEFAULT 0,
    created_at      TEXT     NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bee_event ON bee_event_log(event_source, created_at DESC);
```

Column rationale:
- `acted_on` — 1 when user followed the Bee's suggestion; 0 when ignored or dismissed
- Used to measure which proactive events are actually useful (high `acted_on` rate = keep; low rate = consider removing or making opt-in)

---

### Migration 0035 — `bee_drift_signals`

Used by Phase B4F (Behavioral Drift Detector). Do not create this table until B4F is ready to build — it depends on real run data and I7 being in place.

```sql
CREATE TABLE IF NOT EXISTS bee_drift_signals (
    id               INTEGER  PRIMARY KEY AUTOINCREMENT,
    skill_id         TEXT     NOT NULL,
    step_id          TEXT,
    signal_type      TEXT     NOT NULL
                              CHECK(signal_type IN (
                                  'cost_ceiling_repeat',
                                  'quality_gate_decline',
                                  'override_frequency',
                                  'context_drift',
                                  'retry_climb',
                                  'lane_imbalance'
                              )),
    severity         TEXT     NOT NULL DEFAULT 'info'
                              CHECK(severity IN ('info', 'warn', 'alert')),
    evidence_json    TEXT     NOT NULL DEFAULT '{}',
    bee_narrated     INTEGER  NOT NULL DEFAULT 0,
    resolved         INTEGER  NOT NULL DEFAULT 0,
    resolution_note  TEXT,
    first_seen       TEXT     NOT NULL DEFAULT (datetime('now')),
    last_seen        TEXT     NOT NULL DEFAULT (datetime('now')),
    occurrence_count INTEGER  NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_drift_skill    ON bee_drift_signals(skill_id, resolved, severity);
CREATE INDEX IF NOT EXISTS idx_drift_type     ON bee_drift_signals(signal_type, resolved);
CREATE INDEX IF NOT EXISTS idx_drift_narrated ON bee_drift_signals(bee_narrated, severity);
CREATE INDEX IF NOT EXISTS idx_drift_seen     ON bee_drift_signals(last_seen DESC);
```

Column rationale:
- `evidence_json` — structured data backing the signal: `{ run_ids_sampled, occurrence_count, avg_score, threshold_crossed }`. Every alert the Bee makes is backed by queryable evidence.
- `bee_narrated` — 1 once the Bee has spoken this signal aloud. Prevents repeat narration of the same alert.
- `resolved` — 1 when the user acknowledges or the underlying pattern stops. Drift Detector sets back to 0 if the pattern re-emerges.
- `resolution_note` — optional text set by the system or user explaining how it was resolved (e.g., "cap raised to $0.25", "gate threshold lowered to 0.65").
- `occurrence_count` — incremented each time the Drift Detector's scheduled pass re-confirms the same pattern; drives severity escalation from `info` → `warn` → `alert`.

**Retention:** `bee_drift_signals` rows are cleaned up after 90 days from `last_seen` when `resolved = 1`. Unresolved signals are never auto-deleted.

---

## 11. Build Order

> **This roadmap builds last.** All other platform roadmaps ship before the Bee does. The two exceptions are B1 and B2 — they have no hard platform dependencies and can be built and merged at any time as standalone UI/audio work. Everything from B3 onward waits for the platform to be fully built and populated with real run data.

**Platform readiness checklist before starting B3:**
- [ ] State Store Migrations 0026–0032 applied and populated with real run data
- [ ] Easy Button / Auto-Swarm hardware tier detection shipping
- [ ] Intelligence Roadmap I7 (Execution Debt Tracker) complete
- [ ] Voice Studio Phase 13 complete (validates Python sidecar architecture)
- [ ] At least 30 days of real `intent_log` data exists (required for B4F drift signals to be meaningful)

---

| Phase | Depends on | Effort | Why this order |
|-------|-----------|--------|----------------|
| **B1 — Foundation** | Nothing (greenfield) | 1 week | Ships a working, visible, demo-able bee immediately. No LLM required. Proves the UX concept. Can merge any time. |
| **B2 — Voice Input** | B1 (audio pipeline ready) | 1 week | Closes the voice loop. whisper.cpp sidecar + push-to-talk. Full voice interaction on any hardware. Can merge any time. |
| **B3 — Router** | B2 + BitNet weights + Auto-Swarm tier detection | 1–2 weeks | Replaces keyword matching with intent classification. Confidence scoring is non-negotiable. Needs hardware tier to configure whisper + BitNet correctly. |
| **B4A–B4E — App Intelligence** | B3 + State Store Migrations 0026–0032 + real run data | 2 weeks | Makes the Bee knowledgeable about this specific app's state. B4C (governance reader) is the differentiator — useless without real `intent_log` data. |
| **B4F — Drift Detector** | B4A–B4E + I7 (Execution Debt Tracker) + 30+ days run history | 1–2 weeks | Background analysis pass on existing SQLite data. Meaningless on day 1 — requires real run patterns to surface real signals. Wires to I7 as the Bee's voice for execution debt. |
| **B5 — Action Execution** | B4 complete (screen awareness in place) | 1 week | Guided workflows and navigation. Turns the Bee from an explainer into an operator. |
| **B6 — Polish** | B5 (full pipeline proven) | 2 weeks | Lip sync, proactive events, wake word, voice personality. The "wow" layer. Safe to skip if time is tight — everything below B6 is already excellent without it. |

**Total estimated effort:** 9–12 weeks for B1 through B6 (including B4F).

**Minimum viable Bee (B1 + B2 + B3 fast path):** 3 weeks. Voice-enabled bee, push-to-talk, whisper transcription, BitNet intent routing, template responses. Fully local, any hardware. No governance reader, no drift signals, no lip sync — but fully functional and demo-able.

**Full Bee (all phases including B4F):** Only after all other roadmaps are complete and the platform has real data.

---

## Ports

| Server | Port | Serves |
|--------|------|--------|
| `bee_server.py` | 7870 | Piper TTS for Bee (streaming PCM) |
| `bee_brain_server.py` | 7871 | BitNet intent router (JSON in/out) |

Both are bundled Python servers following the existing server startup pattern in `servers.rs`. Both ports are excluded from any network exposure — local loopback only.

---

*The Bee Bot Roadmap v1.1 — More AI by Trier OS — 2026-05-20*  
*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*
