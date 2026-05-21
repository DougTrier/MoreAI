# Phase 43 Roadmap — Natural Language Agent Conversation

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** Deferred — depends on CanvasOS completion + Phase 13 Voice Studio stability  

> **Core thesis:** The final interface to More AI agents is spoken language. Type-to-chat is friction. Voice-to-agent removes it entirely. Phase 43 makes every More AI agent a spoken conversation partner — listening, responding, and taking action — while the governance framework stays intact.

---

## Overview

Phase 43 transforms the More AI Swarm into a voice-native interface. Users speak naturally; agents respond in synthesized voice (Phase 13 Chatterbox); the same governance pipeline (Phase 20B/34/37) applies to every spoken command. The Unified Agent Interface (Phase 29) becomes the spoken command bar.

This is **not** a thin wrapper on a cloud speech service. Voice processing is local-first. STT is Whisper (local). TTS is Chatterbox (Phase 13.5). No audio leaves the machine unless the user explicitly connects an external model.

---

## Dependency Gates

Phase 43 does not build until:

| Gate | Requirement | Why |
|---|---|---|
| Phase 13.3 ✅ | Voice conversion (HuBERT + FAISS) | Voice model infrastructure in place |
| Phase 13.5 ✅ | Chatterbox TTS | Agent voice synthesis backend |
| Phase 29 ✅ | Unified Agent Interface | Command routing backbone |
| Phase 20B ✅ | Bounded Autonomy Guardrails | Agent response authority scope |
| Phase 37 ✅ | Cryptographic Audit Chain | All spoken commands must be audited |
| CanvasOS ready | Full CanvasOS surface stabilized | Voice I/O is the capstone interaction surface; CanvasOS must be stable first |

---

## Architecture

```
Microphone input
        │
        ▼ 43A — Local STT (Whisper)
Transcript text
        │
        ▼ 43B — Intent Router
        │   ↓ spoken intent → CLICommand envelope
        │   Governance pipeline (Phase 20B/34 checks)
        ▼ 43C — Agent Dispatch (Phase 29 Unified Agent)
Agent executes task
        │
        ▼ 43D — Voice Response Synthesis (Chatterbox / Phase 13.5)
Spoken response (24 kHz WAV → audio output)
        │
        ▼ 43E — Conversation Context Manager
        (tracks multi-turn spoken sessions, referential context)
```

---

## Sub-phases

### 43A — Local Speech-to-Text

**Engine:** Whisper (OpenAI, MIT license) via `whisper-rs` crate or Python subprocess (reuses `scripts/` pattern from Phase 13)

**Model options:**

| Model | Size | WER | Notes |
|---|---|---|---|
| `whisper-tiny` | 75 MB | ~10% | Fast, adequate for command intent |
| `whisper-base` | 145 MB | ~7% | Default — good balance |
| `whisper-small` | 461 MB | ~5% | Higher accuracy; recommended if VRAM available |
| `whisper-medium` | 1.5 GB | ~3.5% | Premium quality |

**Default:** `whisper-base`. User upgrades in Settings → Voice Agent.

**Processing:**
- Push-to-talk mode (default): recording starts on key hold (Ctrl+Space), ends on release
- Wake-word mode (opt-in): passive listener; activates on "Hey More AI"
- Auto-punctuation and capitalization (Whisper native)
- Language auto-detection or user lock (Settings)

**Output:** Transcript text forwarded to 43B Intent Router — identical interface to typed input.

### 43B — Intent Router (Spoken Commands)

Extends Phase 29's keyword-based intent routing with speech-specific pre-processing:

- **Disfluency removal:** strips "um", "uh", "like" from transcript before routing
- **Command normalization:** "run the swarm on this" → `@more-ai/swarm run`
- **Referential resolution:** "do that again" → re-dispatch previous intent from conversation context (43E)
- **Ambiguity surface:** if confidence < 0.6, asks clarifying question (spoken, via 43D) before dispatching

All spoken intents produce a standard `CLICommand` envelope — no special path for voice. The governance pipeline is identical.

### 43C — Agent Dispatch

No new work. Phase 29 `resolve_intent` handles routing. The difference: the source field in the `intent_plans` record is `"voice"` instead of `"text"`.

Phase 37 audit chain records `SessionStart` with `input_mode: "voice"` so audit exports reflect the interaction modality.

### 43D — Voice Response Synthesis

**Primary backend:** Chatterbox TTS (Phase 13.5 `generate_chatterbox_clone`)

**Response preparation:**
- Agent text response is trimmed to a spoken form: markdown removed, code blocks replaced with "here's the code I generated", tables converted to spoken summaries
- `response_length` setting: Brief (1–2 sentences), Normal (full response), Detailed (adds clarification offers)

**Voice persona:**
- Default: system voice (Chatterbox zero-shot with no reference audio)
- Custom: user can assign a trained voice model (Phase 13.2/13.3) as the agent's speaking persona
- Per-agent voice assignment (different voice for Swarm vs. Skills vs. IDE agent)

**Audio playback:**
- Tauri's `tauri-plugin-shell` or direct `rodio` playback via Rust command
- Interruption: Escape key stops playback immediately
- Volume control in Settings → Voice Agent

### 43E — Conversation Context Manager

Maintains a rolling spoken session context:

```json
{
  "session_id": "...",
  "input_mode": "voice",
  "turns": [
    {
      "turn_id": 1,
      "spoken_input": "Summarize the project roadmap",
      "transcript_confidence": 0.94,
      "intent_resolved": "swarm:summarize",
      "agent_response_text": "...",
      "agent_response_audio": "path/to/response_1.wav",
      "timestamp": "..."
    }
  ],
  "active_context": {
    "last_topic": "project roadmap",
    "last_agent": "@more-ai/swarm",
    "pending_clarification": null
  }
}
```

**Multi-turn resolution:**
- "The second one" → resolved to the second item from the previous agent response
- "Run it again" → re-dispatches last intent
- "Actually, use GPT-4o instead" → modifies last command's model parameter and re-runs

**Session persistence:** Voice sessions stored in `more_ai.db`. Audio files stored in `AppData/voice_sessions/{session_id}/`. TTL: 7 days unless pinned.

---

## Database

No new migrations. Uses:

| Table | Migration | Use |
|---|---|---|
| `intent_plans` | 0052 | Voice-sourced intents stored with `source: "voice"` |
| `intent_steps` | 0052 | Step execution log |
| `audit_entries` | 0060 | All voice commands in audit chain |

Voice session files stored to filesystem (`AppData/voice_sessions/`). Session metadata stored in existing `more_ai.db` via a JSON column on `intent_plans`.

---

## Settings Surface

**Settings → Voice Agent:**

| Setting | Default | Options |
|---|---|---|
| Input mode | Push-to-talk | Push-to-talk / Wake word / Manual |
| STT model | whisper-base | tiny / base / small / medium |
| Response length | Normal | Brief / Normal / Detailed |
| Agent voice | System default | Any trained voice model (Phase 13.2) |
| Wake word | "Hey More AI" | Configurable string |
| Playback volume | 80% | 0–100% |
| Auto-transcribe to chat | On | On / Off (appends transcript to chat window) |

---

## Governance Constraints

All spoken commands route through the same governance pipeline as typed commands. There is no elevated permission model for voice.

**Additional constraint:** Voice commands that resolve to `risk_level: high` actions trigger a spoken confirmation prompt: *"This will [action]. Say 'confirm' or 'cancel'."* Confirmation is itself voice-input processed through 43A.

This prevents accidental execution of high-risk actions triggered by background noise or misrecognized commands.

**Audit trail:** The Phase 37 audit chain records:
- `SessionStart` with `input_mode: "voice"`
- Each spoken input and its transcript
- The resolved intent
- Confirmation/denial of high-risk commands

---

## Build Order

| Sub-phase | Prerequisite | Output |
|---|---|---|
| 43A — Local STT | CanvasOS stable, Phase 13 ✅ | Voice → text transcript |
| 43B — Intent Router | 43A | Spoken intent → CLICommand |
| 43C — Agent Dispatch | 43B, Phase 29 ✅ | CLICommand executed |
| 43D — Voice Synthesis | 43C, Phase 13.5 ✅ | Agent spoken response |
| 43E — Context Manager | 43D | Multi-turn referential awareness |

43A and 43E can partially prototype before CanvasOS is complete. 43D reuses Phase 13.5 with no additional Python work needed. The primary build work is 43A (Whisper integration) and 43E (context management).

---

## What This Enables

With Phase 43 complete:

- **Walk-up voice control:** Developer speaks "run the firmware analysis on the flash dump I just uploaded" → Phase 42 fires, audit chain records the command, response spoken back
- **Hands-free industrial operation:** Maintenance engineer connected to hardware speaks commands, agent drives the hardware pipeline (Phases 38–42) while engineer's hands are on the machine
- **Spoken documentation:** "Explain what this function does" → Swarm analyzes, reads response aloud, developer keeps eyes on hardware
- **Conversation-driven debugging:** Multi-turn spoken session traces a bug through the codebase without the developer touching a keyboard

This is the capstone interaction surface for More AI. Everything underneath (Swarm, Skills, IDE, Hardware Pipeline) was built to be orchestrated — Phase 43 makes spoken language the orchestrator.
