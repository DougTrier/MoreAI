# Outstanding Tasklist — More AI by Trier OS
**Created:** 2026-05-20  
**Purpose:** Everything that must be finished before revisiting the three active roadmaps (Intelligence, Optimization, CLI).

---

## Part 1 — Incomplete Code Work

These features are partially built. Gates must be completed in order.

### Voice Studio Phase 13

Gates are sequential — each must be verified working before opening the next.

| # | Gate | Feature | Notes |
|---|---|---|---|
| 13.1 | ✅ Done | Vocal isolation (audio-separator / MDX-Net) | `voice_extractor.rs` + `extract_vocals.py` |
| 13.2 | ✅ Done | Voice profile training (HuBERT + FAISS + mel frames) | `voice_trainer.rs` + `train_voice_profile.py` — kNN-VC style, mel_frames.npy added |
| 13.3 | ✅ Done | Voice conversion (kNN-VC: HuBERT → FAISS → mel → Griffin-Lim) | `voice_converter.rs` + `apply_voice_model.py` — spectral transfer fallback for old models |
| 13.4 | ✅ Done | Music integration — trained voice model → ACE-Step `reference_audio_path` | `get_voice_model_music_ref` in `voice.rs` |
| 13.5 | ✅ Done | Chatterbox TTS (Resemble AI, MIT) — `/auto_clone` + `/chatterbox_clone` endpoints | `voice_server.py` + `generate_chatterbox_clone` in `voice.rs` |

---

### Hardware Pipeline — Remaining Gaps

| Phase | Feature | Notes |
|---|---|---|
| 40 | ✅ Done | Driver deployment / OTA flash | `driver_deployer.rs` — `compile_driver`, background watcher, `get_driver_compile_status`, binary path persisted to DB |
| 42 | ✅ Done | Flash dump byte parsing | `parse_flash_dump` in `firmware_revival.rs` — 14 magic-byte signatures, SHA-256, partition map merged into analysis_report |
| 42 | ✅ Done | Automated firmware build execution | `execute_firmware_build` in `firmware_revival.rs` — WSL2 detection, apt prereqs, OpenWrt build, binary discovery |

**All code gaps closed. Cargo check: clean (0 errors, 0 warnings). Exit code 0.**

---

## Part 2 — Roadmap Documents to Write

All roadmaps below are missing. Write them in order. The Bee Bot roadmap is already written (v1.1, build-last designation — do not touch until everything else is done).

### Tier 1 — Write First (Active Features / Partially Built)

- [x] **Voice Studio Phase 13 Roadmap** → `Voice Studio Phase 13 Roadmap.md`  
  Gate-by-gate plan: audio-separator → HuBERT+FAISS training → kNN-VC conversion → Music integration → Chatterbox TTS.  
  All 5 gates documented with algorithm detail, command signatures, Python dependencies, data layout.

- [x] **AI WebView Roadmap (W3–W10)** → `AI WebView Roadmap.md`  
  W1–W2 retrospective. W3 Observation, W4 Intent Translation, W5 Agent Integration, W6 Confidence-Gated Autonomy, W7 Shared Control, W8 Research Extraction, W9 Privacy Audit, W10 Polish.  
  Build order table, database table, all prerequisites mapped.

- [x] **Industrial Hardware Pipeline Roadmap (Phases 35 + 38–42)** → `Industrial Hardware Pipeline Roadmap.md`  
  Full 6-phase pipeline documented. All 3 gaps closed. Complete command surface table.

---

### Tier 2 — Platform Architecture Phases (Write Second)

- [x] **Phases 26–29 Roadmap — Connected Platform Extensions** → `Phases 26-29 Roadmap.md`  
  Phase 26 (Social Context Hub) with StyleProfile schema, Phase 27 (Developer Context) with ProjectContext schema, Phase 28 (Self-Evolution — 28A done, 28B/28C planned), Phase 29 (complete).

- [x] **Phases 32–37 Roadmap — Governance & Security Stack** → `Phases 32-37 Roadmap.md`  
  Phase 32 (Reasoning Memory), 33 (Plan Simulation with SimulationReport JSON), 19B (MCP Host+Server), 20B (Bounded Autonomy + EU AI Act), 34 (Adversarial Swarm), 37 (Audit Chain + EU AI Act articles).

---

### Tier 3 — Future Platform Surfaces (Write Third)

- [x] **Phase 43 Roadmap — Natural Language Agent Conversation** → `Phase 43 Roadmap.md`  
  Whisper STT → Intent Router → Phase 29 Dispatch → Chatterbox synthesis → Conversation Context Manager.  
  Deferred until CanvasOS stable. Full dependency tree documented. Governance constraints (spoken high-risk commands require spoken confirmation).

- [x] **Phase 44 Roadmap — CopilotBridge Subsystem** → `Phase 44 Roadmap.md`  
  `copilot_bridge/` module: auth.rs (GitHub OAuth → keys.db), lsp_host.rs (copilot-language-server), chat_channel.rs, completion.rs, workspace_sync.rs.  
  Phase 27/28 context injected as virtual LSP workspace files. Copilot Chat as Phase 29 `@more-ai/copilot` worker. All suggestions through Phase 34 L1 scan.

---

### Tier 4 — Industrial Moat Extensions

- [x] **Phase 36 Roadmap — Negotiated Autonomy Protocol** → `Phase 36 Roadmap.md`  
  AgentProposal / HumanResponse / CounterOffer protocol. Max 3 rounds. Non-dismissible Tauri dialog. Migration 0059 (`negotiation_log`). Phase 37 audit entries for EU AI Act Article 14.

---

### Tier 0 — CLI Roadmap (Already Complete)

- [x] **Phase 9 — Conductor Mode** spec in `CLI Roadmap.md` v0.6  
- [x] **Phase 6B — Command Simulator** added in v0.9  
- [x] **MVP Vertical Slice callout** added to Build Order in v0.9  
- [x] **Build Order dependencies tightened** in v0.9  

---

### Already Written — Status

| Roadmap | File | Status |
|---|---|---|
| CLI Roadmap | `CLI Roadmap.md` | **v0.9 final — Command Simulator (6B) + MVP Vertical Slice added → Implement next** |
| Intelligence Roadmap | `Intelligence Roadmap.md` | Active — do not touch yet |
| Optimization Roadmap | `Optimization Roadmap.md` | Active — do not touch yet |
| The Bee Bot | `The Bee Bot.md` | Written v1.1 — Build Last |

---

## Summary Checklist

**Code work:**
- [x] Voice Studio Gate 13.2 — HuBERT + FAISS + mel_frames training (`voice_trainer.rs` + `train_voice_profile.py`)
- [x] Voice Studio Gate 13.3 — kNN-VC voice conversion (`voice_converter.rs` + `apply_voice_model.py`)
- [x] Voice Studio Gate 13.4 — Music integration — `get_voice_model_music_ref` in `voice.rs`
- [x] Voice Studio Gate 13.5 — Chatterbox TTS (`voice_server.py` + `generate_chatterbox_clone` in `voice.rs`)
- [x] Phase 40 — Driver deployment pipeline (`driver_deployer.rs`)
- [x] Phase 42 — Flash dump byte parsing (`parse_flash_dump` + `set_flash_dump_path` in `firmware_revival.rs`)
- [x] Phase 42 — Automated firmware build execution (`execute_firmware_build` + `get_firmware_build_status` in `firmware_revival.rs`)

**Roadmap documents:**
- [x] Voice Studio Phase 13 Roadmap → `Voice Studio Phase 13 Roadmap.md`
- [x] AI WebView Roadmap (W3–W10) → `AI WebView Roadmap.md`
- [x] Industrial Hardware Pipeline Roadmap → `Industrial Hardware Pipeline Roadmap.md`
- [x] Phases 26–29 Roadmap → `Phases 26-29 Roadmap.md`
- [x] Phases 32–37 Roadmap → `Phases 32-37 Roadmap.md`
- [x] Phase 43 Roadmap → `Phase 43 Roadmap.md`
- [x] Phase 44 Roadmap → `Phase 44 Roadmap.md`
- [x] Phase 36 Roadmap → `Phase 36 Roadmap.md`

**CLI Roadmap planning (all spec work):**
- [x] Phase 9 — Conductor Mode spec written (in `CLI Roadmap.md` v0.6)
- [x] Phase 6B — Command Simulator added (v0.9)
- [x] MVP Vertical Slice callout added to Build Order (v0.9)
- [x] Build Order dependencies tightened (v0.9)
- [ ] Phase 1 — Internal Agent CLI Bus implementation (first — everything depends on this)
- [ ] MVP Vertical Slice — `@more-ai/ide compile_workspace` end-to-end (validates whole pipe)
- [ ] Phase 2 — Human Operator Terminal
- [ ] Phase 6B — Command Simulator
- [ ] Phase 6 — Governed Autonomous Execution + FULL AUTO
- [ ] Phase 9 — Conductor Mode

---

## ✅ TASKLIST COMPLETE

All code work done. All 8 roadmap documents written. All CLI Roadmap spec work done.

---

## → Next Step

**`CLI Roadmap.md` is now v0.9 — spec complete.**  
Start implementation at Phase 1 (Internal Agent CLI Bus). Read the full roadmap from Phase 1 through Phase 9 before writing a single line of code. The MVP Vertical Slice (Section 13) is the first observable deliverable — everything before it is foundation, everything after it is breadth.
