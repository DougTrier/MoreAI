**Audit Session 2026-06-02 - 02 Internal Audit Preparation**

**Key Observations from Tools (strictly evidence-based, no hallucination):**
- Diagnostics (tsc + cargo check) pass cleanly.
- Massive recent diff: >120 files changed. Many 3D/Avatar/Game modules (threed_*.rs, avatar_studio.rs, game_studio.rs, mcp_stdio.rs) were deleted. MusicGenerator.tsx removed. This indicates aggressive pruning of experimental features.
- Rust side: 80+ command modules registered in mod.rs (including agent_orchestrator, cli_bus, voice, python_sidecar, bee, dugbee_*, port_registry, voice_conductor). lib.rs uses PoolSlot with expect() on DB init. SHUTDOWN_TOKEN for graceful cancellation.
- Python sidecars (bee_server.py on 7874 with edge-tts+Piper, voice_server.py on 7864 with XTTSv2+Chatterbox) use subprocess spawning via python_sidecar.rs helpers. Many *_server.py exist (musicgen, sfx, image, video, browser, embedding, etc.).
- CLI Router (cli_bus.rs): Comprehensive governance with CLIMode (Off→FullAuto), TrustDomain (Internal→Federated), ActionTier. Uses governance_hash, provenance_sig.
- No explicit VRAM/quantization/tokenizer files visible in top-level index (vram_guard.rs exists in lib but low visibility). Model layer routed through models.rs + ollama/openrouter commands.
- Security: server_auth token per-session, TokenAuth middleware on Python FastAPIs, but multiple std::process::Command and fs:: calls across Rust/Python boundary.
- P2P: webrtc, nostr-sdk, mdns-sd, port_registry present.
- Previous audits (Swarm Code Audit.md, 01 DeepSeek, OPENAI_CODEBASE_AUDIT) exist; this is follow-on (02 Internal Audit.MD).

**Lesson (post_agent_note style):** Large surface area of Python sidecars + dynamic port management + heavy async Mutex usage creates high risk of orphaned processes, port conflicts, and silent failures on restart. Deletions of 3D pipeline suggest recent architectural pivot away from heavy GPU features — must verify Model/Voice layers did not assume those components.

**Current State for 02 Internal Audit:** Ready to produce discovery-only MD report based on code inspected via tools. No code changes made. Next step is to output 02 Internal Audit.MD exactly per spec.
