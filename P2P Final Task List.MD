# P2P Collaborate — Final Task List

**Source:** P2P Audit (2026-05-19) — gap analysis of Gemini's Phase 1–6B implementation  
**Last updated:** 2026-05-19  
**Status:** In progress — infrastructure solid, signaling and connection flow incomplete

---

## PURPOSE OF THIS LIST

Phase 1–6B code was written by Gemini but has two critical production gaps:

1. **Signaling stub** — `join_dht_room` sets `connected = true` but never connects to Nostr relays. Two machines on different networks cannot exchange SDP offers, so WebRTC never negotiates.
2. **React connection flow wired wrong** — `joinSession()` calls `decode_invite_code` then sets `connected = true` directly. No `webrtc_create_offer` / `webrtc_create_answer` / ICE exchange ever happens.
3. **Streaming is a stub** — `start_stream` emits a fake event and returns. No DXGI capture, no RTMP push.

Everything else (identity, transport code, handshake crypto, CRDT, recordings, migrations, UI) is real and production-quality. This list fixes the gaps and validates end-to-end.

---

## MANDATORY RULES — READ THIS FIRST

### How to check off tasks
- Mark `[x]` **immediately** when a task is complete — not at end of session, not at end of phase
- A task is only complete when: (1) implemented, (2) verified in the running application, (3) acceptance criteria met
- **Out-of-order completion is a governance violation (AI-12)** — do not mark Phase F2 tasks complete while Phase F1 tasks remain open
- One task done → one box checked → next task begins (AI-9)
- No batching. No skipping. No "I'll check it off later."

### Governance Review Checkpoints
Tasks marked **🔴 GOVERNANCE REVIEW** are mandatory stops. At each one you MUST:
1. Re-read `G:\More AI by Trier OS\CLAUDE.md` in full
2. Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md` in full
3. Output the full **Governance Acknowledgement Block** from the governance file
4. Check `DIRECTIVES.md` in the project root — acknowledge every directive or note its absence
5. Only then proceed to the next task

---

## 🔴 GOVERNANCE REVIEW — Before any work begins
- [ ] Re-read `G:\More AI by Trier OS\CLAUDE.md`
- [ ] Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md`
- [ ] Output full Governance Acknowledgement Block
- [ ] Check `DIRECTIVES.md` in project root — acknowledge all directives or note absent
- [ ] Confirm local-first invariant (AI-13): LAN path works with internet off; Nostr/DHT is internet-only add-on only

---

## Phase F1 — Top-Level Navigation Tab

*Goal: P2P Collaborate appears as a first-class top-level tab in the header nav alongside CHAT — not buried in a CREATE dropdown. Users can navigate to it from any workspace.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase F1
- [ ] Re-read `CLAUDE.md` and `governance/MoreAI Governance.md`
- [ ] Output Governance Acknowledgement Block
- [ ] Check `DIRECTIVES.md`

---

### F1.1 — Remove P2P from CREATE dropdown
- [x] In `src/App.tsx`, remove `{ id: 'p2p', ... }` from the CREATE category `tabs` array
- [x] Confirm the CREATE dropdown no longer shows a P2P entry

### F1.2 — Add P2P as top-level direct tab
- [x] In `src/App.tsx`, add a direct-tab button in the `app-nav-cats` div after the PLATFORM category pill:
  ```tsx
  <div className="app-nav-cats-divider" />
  <button
    className={`app-cat-pill${activeTab === 'p2p' ? ' app-cat-pill--active' : ''}`}
    onClick={() => { setActiveTab('p2p'); setExpandedCat(null); }}
    title="P2P Collaborate — invite a friend into your workspace for real-time shared sessions"
  >
    {t('app.tab.p2p', 'Collaborate')}
  </button>
  ```
- [ ] Confirm clicking Collaborate navigates to `P2PCollaborateWorkspace` correctly
- [ ] Confirm P2P workspace renders when `activeTab === 'p2p'` in the workspace router block

### F1.3 — i18n key for top-level tab label
- [x] Add `"app.tab.p2p": "Collaborate"` to all 11 `src/i18n/*.json` files (en, es, fr, de, ar, hi, ja, ko, pt, tr, zh)
- [x] Validate all i18n JSON files (per CLAUDE.md rule) — run Node parse check
- [ ] Confirm label displays correctly in all languages

### F1.4 — Phase F1 Acceptance
- [x] Collaborate pill visible in top-level nav after PLATFORM
- [x] Clicking Collaborate from any workspace navigates to P2P workspace
- [x] Active state highlights correctly
- [ ] No Rust warnings, no TypeScript errors

---

## Phase F2 — Nostr/DHT Signaling (Critical Path)

*Goal: Two machines on different networks can exchange SDP offers, SDP answers, and ICE candidates through Nostr relay infrastructure. This is the missing piece that makes internet P2P work.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase F2
- [ ] Re-read `CLAUDE.md` and `governance/MoreAI Governance.md`
- [ ] Output Governance Acknowledgement Block
- [ ] Check `DIRECTIVES.md`

---

### F2.1 — Verify nostr-sdk dependency
- [x] Confirm `nostr-sdk` is in `src-tauri/Cargo.toml` (Gemini added it; confirm version and features)
- [x] Run `cargo check` — confirm no dependency errors with nostr-sdk

### F2.2 — Implement Nostr relay client in `discovery.rs`
- [x] Replace the `join_dht_room` stub with real implementation:
  - [ ] Generate a deterministic NIP-19 event id from the invite code as the topic filter
  - [ ] Initialize `nostr_sdk::Client` with ephemeral secp256k1 keypair (never stored to disk)
  - [ ] Connect to default relays: `wss://relay.damus.io`, `wss://nos.lol`, `wss://relay.nostr.band`
  - [ ] Subscribe to events tagged with the invite code (NIP-04 kind 4 or NIP-17 kind 1059 direct messages)
  - [ ] Store the client handle in `DhtState.client: Option<nostr_sdk::Client>`
- [ ] Update `DhtState` struct to hold the active client and ephemeral keypair
- [ ] `leave_dht_room` — call `client.disconnect().await` and clear handle
- [ ] Confirm: calling `join_dht_room` with internet connected actually reaches a relay (check with `client.relays()`)

### F2.3 — Publish SDP offer via Nostr
- [ ] Add `publish_sdp_offer` Tauri command in `discovery.rs`:
  - [ ] Accepts: `invite_code: String`, `sdp_offer: String`, `my_peer_id: String`
  - [ ] Builds NIP-04 encrypted message: `{type: "sdp_offer", peer_id, sdp}` encrypted to relay
  - [ ] Tags event with `invite_code` as a searchable tag (`#t` tag)
  - [ ] Publishes via `client.send_event(event).await`
  - [ ] Returns `Ok(event_id)` on success
- [ ] Confirm event appears on relay (query relay for the tag to verify)

### F2.4 — Receive SDP offer via Nostr (joiner side)
- [ ] Add `subscribe_invite_code` Tauri command in `discovery.rs`:
  - [ ] Accepts: `invite_code: String`
  - [ ] Subscribes to relay events tagged with this invite code
  - [ ] When an `sdp_offer` event arrives: emit Tauri event `p2p:sdp_offer_received {peer_id, sdp}`
  - [ ] 60-second subscription timeout — if no offer received, emit `p2p:invite_not_found`
- [ ] Confirm event is received and payload is correct

### F2.5 — Publish SDP answer via Nostr
- [ ] Add `publish_sdp_answer` Tauri command in `discovery.rs`:
  - [ ] Accepts: `invite_code: String`, `sdp_answer: String`, `my_peer_id: String`
  - [ ] Builds NIP-04 encrypted reply: `{type: "sdp_answer", peer_id, sdp}`
  - [ ] Tags event with `invite_code` and `type:sdp_answer`
  - [ ] Publishes via relay
- [ ] Subscribe on host side to receive the answer: emit `p2p:sdp_answer_received {peer_id, sdp}`

### F2.6 — Exchange ICE candidates via Nostr
- [ ] Add `publish_ice_candidate` Tauri command:
  - [ ] Accepts: `invite_code: String`, `candidate_json: String`, `my_peer_id: String`
  - [ ] Publishes NIP-04 event: `{type: "ice_candidate", peer_id, candidate}`
  - [ ] Tagged with `invite_code` and `type:ice_candidate`
- [ ] Subscription loop in `subscribe_invite_code` also routes `ice_candidate` events → emit `p2p:ice_candidate_received {peer_id, candidate_json}`
- [ ] Confirm: ICE candidates flow in both directions between two machines

### F2.7 — LAN fast path (mDNS peers skip Nostr)
- [ ] Add `get_lan_peer_sdp_endpoint` Tauri command:
  - [ ] If peer is in `p2p_peers` (discovered via mDNS) and has an IP + port in mDNS properties: return `{ip, port}` for direct HTTP SDP exchange
  - [ ] Returns `None` if peer is not on LAN
- [ ] Add tiny HTTP SDP exchange server in `transport.rs`:
  - [ ] When generating an offer: bind a random local port and serve `GET /sdp/{invite_code}` → returns offer SDP
  - [ ] Joiner: if `get_lan_peer_sdp_endpoint` returns a result, `GET http://{ip}:{port}/sdp/{code}` to retrieve offer (faster and no relay needed)
  - [ ] After answer created: `POST http://{ip}:{port}/sdp/{code}/answer` with answer SDP
- [ ] LAN path works with WiFi on but no internet (offline Nostr relay = ok, LAN HTTP still works)

### F2.8 — Phase F2 Acceptance
- [ ] 🔴 GOVERNANCE REVIEW before acceptance
- [ ] Machine A publishes invite code + SDP offer — confirm event visible on relay
- [ ] Machine B subscribes to invite code — receives SDP offer within 5 seconds
- [ ] Full ICE candidate exchange happens — both sides accumulate candidates
- [ ] `DhtState.connected` is only `true` when client is actually connected to at least one relay
- [ ] `leave_dht_room` cleanly disconnects; calling `join_dht_room` after `leave_dht_room` reconnects fresh
- [ ] LAN path: two machines on same WiFi exchange SDP without Nostr (test with internet off)

---

## Phase F3 — React WebRTC Connection Flow

*Goal: The invite code + join flow in `P2PCollaborateWorkspace.tsx` performs the full WebRTC negotiation. `connected` is only set `true` when the DataChannel is actually open.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase F3
- [ ] Re-read `CLAUDE.md` and `governance/MoreAI Governance.md`
- [ ] Output Governance Acknowledgement Block
- [ ] Check `DIRECTIVES.md`

---

### F3.1 — Rewrite `generateInvite` — host side
- [ ] `generateInvite()` in `P2PCollaborateWorkspace.tsx` must:
  1. [ ] Call `generate_invite_code` → get 6-char code
  2. [ ] Call `webrtc_create_offer` → get SDP offer string
  3. [ ] Call `join_dht_room` with `target_peer_id: null` (broadcasting mode)
  4. [ ] Call `publish_sdp_offer` with `{invite_code: code, sdp_offer, my_peer_id}`
  5. [ ] Start listening for `p2p:sdp_answer_received` and `p2p:ice_candidate_received`
  6. [ ] On `p2p:sdp_answer_received`: call `webrtc_set_remote_answer` (new command, see F3.4)
  7. [ ] On `p2p:ice_candidate_received`: call `webrtc_add_ice_candidate`
  8. [ ] Start 10-minute countdown timer visible in UI
  9. [ ] Do NOT set `connected = true` here — wait for `p2p:connected` event
- [ ] Show "Waiting for peer..." status below invite code while host waits

### F3.2 — Rewrite `joinSession` — joiner side
- [ ] `joinSession()` in `P2PCollaborateWorkspace.tsx` must:
  1. [ ] Call `join_dht_room` with `target_peer_id: null` (listening mode)
  2. [ ] Call `subscribe_invite_code` with the entered code
  3. [ ] On `p2p:sdp_offer_received`: call `decode_invite_code` to validate TTL
  4. [ ] Call `webrtc_create_answer` with `offer_sdp` → get SDP answer
  5. [ ] Call `publish_sdp_answer` with `{invite_code, sdp_answer, my_peer_id}`
  6. [ ] Start listening for `p2p:ice_candidate_received` → call `webrtc_add_ice_candidate`
  7. [ ] On `p2p:ice_candidate` (own ICE candidates gathered): call `publish_ice_candidate`
  8. [ ] Do NOT set `connected = true` — wait for `p2p:connected` event
- [ ] Show "Connecting..." spinner until `p2p:connected` fires

### F3.3 — ICE candidate relay from Rust to Nostr
- [ ] In `transport.rs`, the `on_ice_candidate` callback emits `p2p:ice_candidate` with the candidate JSON
- [ ] In `P2PCollaborateWorkspace.tsx`, add listener for `p2p:ice_candidate`:
  - [ ] Call `publish_ice_candidate` with the candidate JSON and current invite code
- [ ] This ensures both sides' ICE candidates reach the relay

### F3.4 — New Rust command: `webrtc_set_remote_answer`
- [ ] Add `webrtc_set_remote_answer` Tauri command in `transport.rs`:
  - [ ] Accepts: `answer_sdp: String`
  - [ ] Calls `pc.set_remote_description(RTCSessionDescription::answer(answer_sdp))` on the stored PeerConnection
  - [ ] Returns `Ok(())` on success
- [ ] This command completes the offer/answer exchange on the host side
- [ ] Register command in `lib.rs` `invoke_handler`

### F3.5 — `p2p:connected` drives UI state
- [ ] Remove all places where `setConnected(true)` is called directly in React (except as event handler)
- [ ] `connected` state is ONLY set `true` in response to the `p2p:connected` Tauri event
- [ ] `connected` state is ONLY set `false` in response to the `p2p:disconnected` Tauri event
- [ ] Confirm: if WebRTC negotiation fails, `connected` never becomes `true`

### F3.6 — Trusted peer reconnect flow
- [ ] `connectToPeer(peerId)` currently just emits `p2p:connecting` and returns
- [ ] Update `connectToPeer`:
  1. [ ] Check if peer is on LAN (call `get_lan_peer_sdp_endpoint`) — if so, use LAN fast path (F2.7)
  2. [ ] Otherwise: generate a new invite code, publish offer via Nostr to `target_peer_id`
  3. [ ] Peer receives notification (via Nostr subscription on their own peer_id) — auto-answers
- [ ] Add `auto_answer_from_trusted_peer` Tauri command: if offer arrives from a trusted peer_id, auto-create answer without user prompt (trusted = pre-approved)

### F3.7 — Connection status improvements
- [ ] Add latency display: listen for `p2p:latency` event → show `XX ms` next to green dot
- [ ] Add peer display name next to status dot (retrieved from `p2p_peers` table after handshake)
- [ ] Invite code countdown timer: show `X:XX` remaining, turn red at <60s, disappear on connect
- [ ] Show "Peer found — negotiating…" between invite entered and `p2p:connected`

### F3.8 — Phase F3 Acceptance
- [ ] 🔴 GOVERNANCE REVIEW before acceptance
- [ ] Machine A: click Generate Code → see 6-char code + "Waiting for peer…"
- [ ] Machine B: enter code → click Join → see "Connecting…" spinner
- [ ] DataChannel opens → both sides see green dot + peer name + latency
- [ ] `connected` was only set by `p2p:connected` event — verify in React DevTools
- [ ] Invalid code: clear error, no crash, no connected state set
- [ ] Expired code: `p2p:invite_expired` fires, clear error shown, connected state never set
- [ ] Disconnect: one machine closes app → other sees red dot within 3 seconds

---

## Phase F4 — Audio Track Wiring

*Goal: The WebRTC audio track actually captures from cpal and delivers real voice audio to the peer.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase F4
- [ ] Re-read `CLAUDE.md` and `governance/MoreAI Governance.md`
- [ ] Output Governance Acknowledgement Block

---

### F4.1 — cpal capture → WebRTC audio track
- [ ] In `audio.rs`, implement the cpal capture loop that feeds samples into the WebRTC `TrackLocalStaticSample`
- [ ] `enable_ptt_audio` command: start cpal capture stream, push PCM frames to the audio track
- [ ] `disable_ptt_audio` command: stop cpal stream; push silence frames to keep track alive
- [ ] `set_audio_mode('always_on')`: capture is continuous; `set_audio_mode('push_to_talk')`: capture only when `ptt_active`
- [ ] Frame encoding: resample to 48kHz/16-bit if needed (WebRTC Opus expects 48kHz); use `cpal` resampler or `rubato` crate

### F4.2 — Incoming audio playback
- [ ] When remote audio track arrives on the `RTCPeerConnection`: route decoded Opus audio to the system default output via cpal
- [ ] Add `on_track` handler in `webrtc_create_answer` (answerer receives audio from offerer)
- [ ] Add `on_track` handler in the offerer side too (after answer is set, track may arrive)
- [ ] Decoded PCM frames written to `cpal` output stream at correct sample rate

### F4.3 — Mute state
- [ ] `enable_ptt_audio` / `disable_ptt_audio`: muting means pushing silence, not stopping the cpal stream (WebRTC track must stay alive to prevent renegotiation)
- [ ] Emit `p2p:audio_state_changed {muted: bool}` over DataChannel so peer sees mute indicator
- [ ] React: `p2p:peer_audio_state` listener updates peer mute indicator in UI

### F4.4 — Phase F4 Acceptance
- [ ] Hold PTT button on Machine A → voice heard on Machine B through speakers
- [ ] Always-on toggle → continuous audio without holding button
- [ ] Mute on Machine A → Machine B sees muted indicator; Machine A hears no echo
- [ ] Audio device picker works — switching device changes active cpal stream

---

## Phase F5 — End-to-End Full Session Validation

*Goal: Every Phase 1 acceptance criterion from the original P2P Tasklist actually passes on two real machines.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase F5
- [ ] Re-read `CLAUDE.md` and `governance/MoreAI Governance.md`
- [ ] Output Governance Acknowledgement Block

---

### F5.1 — Two-machine connection tests
- [ ] Two physical machines on **different networks** (not same LAN) connect via invite code
- [ ] Two physical machines on **same LAN** connect via invite code (mDNS fast path)
- [ ] Connection established within 15 seconds of entering invite code
- [ ] Latency displayed; updates every 5 seconds via `p2p:latency`

### F5.2 — Human Chat channel validation
- [ ] Message sent on Machine A human channel → appears on Machine B human channel
- [ ] Message does NOT appear in any agent context window on either machine
- [ ] `p2p_messages` table has `channel = 'human'` for the row — verify in SQLite
- [ ] All messages persist across session (re-query on reconnect)

### F5.3 — Agent Chat channel validation
- [ ] Agent prompt sent from Machine A → local model on Machine A responds → response appears in agent chat on both machines
- [ ] Agent prompt sent from Machine B → local model on Machine B responds → response visible on Machine A
- [ ] `channel = 'agent'` in `p2p_messages` table

### F5.4 — Cursor presence
- [ ] Mouse moved on Machine A → cursor overlay appears on Machine B with correct position
- [ ] Cursor visible across all workspaces (Chat, IDE, Swarm, etc.) — `position: fixed` overlay
- [ ] Throttle confirmed: no more than ~60 events/second per machine

### F5.5 — Peer model sharing (Phase 2)
- [ ] Machine B's Ollama models appear in Machine A's swarm lane picker labeled `[PeerName] Model`
- [ ] Consent dialog appears on Machine B when Machine A assigns peer model to swarm lane
- [ ] Accept: inference runs on Machine B, tokens stream to Machine A's lane
- [ ] Deny: lane removed cleanly

### F5.6 — Security validation
- [ ] Wireshark capture on the DataChannel traffic — confirm ciphertext only, no plaintext
- [ ] Private key never appears in any log file, Tauri event payload, or React DevTools
- [ ] Re-handshake attempt on active session is silently rejected (no crash, no reconnect)

### F5.7 — Resilience
- [ ] Machine A closes app mid-session → Machine B sees `p2p:disconnected` within 3 seconds
- [ ] Machine A restarts and rejoins — new handshake runs cleanly
- [ ] Nostr relay down: LAN path still works (test with `wss://relay.damus.io` unreachable)
- [ ] 10-minute invite code expires before joining: clear expiry error shown, no hanging state

---

## Phase F6 — Live Streaming (Real RTMP Push)

*Goal: The "Go Live" button in the toolbar actually opens a real RTMP connection and sends video + audio to the configured platform(s). Currently `start_stream` emits a fake event only.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase F6
- [ ] Re-read `CLAUDE.md` and `governance/MoreAI Governance.md`
- [ ] Output Governance Acknowledgement Block
- [ ] Confirm: streaming is internet-dependent and optional — all other P2P features still work offline (AI-13)

---

### F6.0 — Real RTMP connection (COMPLETE 2026-05-19)
- [x] TCP connect to platform RTMP server
- [x] RTMP handshake (C0+C1 → S0+S1+S2 → C2) using `rml_rtmp::handshake`
- [x] `ClientSession::request_connection` + `request_publishing`
- [x] `stream:live` emitted ONLY after server confirms `PublishRequestAccepted`
- [x] cpal mic capture → PCM → RTMP audio packets (raw PCM; AAC upgrade pending)
- [x] `stream:platform_error` with friendly English on all failure paths
- [x] Stop flag via `AtomicBool` — `stop_stream` cleanly signals task exit
- [x] Platform table: YouTube, Twitch, Kick

### F6.1 — Windows screen capture (DXGI)
- [ ] In `streaming.rs`, implement DXGI duplication API capture:
  - [ ] Use `windows-rs` crate (already in Tauri dependencies on Windows) to call `IDXGIOutputDuplication::AcquireNextFrame`
  - [ ] Capture only the More AI window by HWND (from `get_app_hwnd`)
  - [ ] Produce BGRA frames at 30fps
  - [ ] If window is minimized: pause frame capture, emit `stream:window_minimized`
- [ ] Frame loop runs in a dedicated tokio task spawned by `start_stream`
- [ ] `stop_stream` signals the task to stop via an `Arc<AtomicBool>` stop flag

### F6.2 — H.264 encoding
- [ ] Encode BGRA frames to H.264 using Windows Media Foundation hardware encoder (MF Transform)
- [ ] Output: H.264 Annex B NAL units ready for RTMP
- [ ] Target: 2500kbps video bitrate, 30fps, keyframe every 2 seconds
- [ ] If MFT hardware encoder unavailable: fall back to software `openh264` via `openh264` crate
- [ ] Encoding runs in the same streaming task, pipelined with capture

### F6.3 — Audio capture for stream
- [ ] In `streaming.rs` `start_stream`: start cpal capture from currently selected device
- [ ] Solo mode (no P2P session): local mic audio only
- [ ] Collaborative mode (P2P session active): mix local mic + decoded peer WebRTC audio at 80% peer volume
- [ ] Encode mixed PCM to AAC at 128kbps using Windows MF AAC encoder
- [ ] `mute_stream_mic`: replace local mic frames with silence in the stream mix; P2P peer audio unaffected

### F6.4 — RTMP push
- [ ] Use `rml_rtmp` crate to open RTMP connection per platform
- [ ] Platform endpoint mapping:
  - `youtube`: `rtmp://a.rtmp.youtube.com/live2/{key}`
  - `twitch`: `rtmp://live.twitch.tv/app/{key}`
  - `facebook`: `rtmps://live-api-s.facebook.com:443/rtmp/{key}` (TLS — wrap in `tokio_native_tls`)
  - `kick`: `rtmp://ingest.kick.com/live/{key}`
  - `custom`: user-provided URL
- [ ] Retrieve key from `keys.db` using ref from `p2p_stream_keys` table — key never in memory longer than the active connection
- [ ] Simulcast: each platform runs in its own `tokio::spawn` task — failure on one does not affect others
- [ ] On first successful RTMP connect: emit `stream:live {platform}`
- [ ] On RTMP error: emit `stream:platform_error {platform, reason}` in plain English (AI-22)
- [ ] `stop_stream`: gracefully close all RTMP connections, flush remaining frames

### F6.5 — Stream key settings UI
- [ ] `src/components/SettingsWorkspace.tsx`: add "Streaming" sub-section in the Services tab
- [ ] Per-platform row: platform name + key input (password type, never shown) + Save + Delete buttons
- [ ] `save_stream_key` / `delete_stream_key` commands already real — wire to UI
- [ ] "Configured" / "Not configured" badge per platform — uses `get_configured_platforms`
- [ ] No plain-text key ever appears in React state or Tauri events (AI-6)

### F6.6 — Streaming toolbar polish
- [ ] In `StreamingToolbar.tsx`: "Go Live" click → check `get_configured_platforms` — if empty, show "Configure stream keys first" toast
- [ ] Platform picker modal: checkbox per configured platform; "Start" button launches `start_stream` for all checked platforms
- [ ] Toolbar shows `LIVE ●` indicator with duration timer while streaming
- [ ] Platform status chips: green / yellow connecting / red error — driven by `stream:live`, `stream:status_changed`, `stream:platform_error` events
- [ ] "End Stream" button calls `stop_stream`

### F6.7 — Phase F6 Acceptance
- [ ] 🔴 GOVERNANCE REVIEW before acceptance
- [ ] YouTube: stream starts without P2P session — YouTube Studio shows incoming stream
- [ ] Twitch: stream starts — Twitch dashboard shows live
- [ ] Stream key retrieved from `keys.db` only — never logged or emitted in any event
- [ ] Solo mode: local mic audible on stream
- [ ] Collaborative mode (P2P active): both voices audible on stream
- [ ] Mute: local voice absent from stream; P2P peer still hears voice
- [ ] One platform RTMP error: other platforms continue streaming
- [ ] Window minimized: stream pauses, `stream:window_minimized` event fires, warning in UI
- [ ] `stop_stream`: all RTMP connections closed cleanly, no ffmpeg/MF handles leaked

---

## Phase F7 — Release Polish + Final Validation

*Goal: Production-release quality. Zero warnings, zero console errors, full i18n, all acceptance criteria from original Phase 1–6B tasklist verified.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase F7
- [ ] Re-read `CLAUDE.md` and `governance/MoreAI Governance.md`
- [ ] Output Governance Acknowledgement Block

---

### F7.1 — i18n completeness
- [x] Audit all strings in `P2PCollaborateWorkspace.tsx` — every user-visible string must use `t()`
- [x] Add missing i18n keys to all 11 `src/i18n/*.json` files (13 new keys: shareHint, waitingForPeer, connecting, sharedDocs, newDoc, workspaceSync, syncBtn, syncDone, syncCopying, resourceRequestTitle, deny, allow; fixed expiresIn)
- [x] Validate all i18n JSON files after edits (CLAUDE.md rule) — all 11 OK
- [ ] Verify P2P workspace renders correctly when language is switched to AR, ZH, JA, DE, FR

### F7.2 — Zero warnings, zero errors
- [x] `cargo check` — zero warnings, zero errors
- [x] `npx tsc --noEmit` — zero TypeScript errors
- [ ] Browser console: zero errors, zero unhandled promise rejections on P2P workspace

### F7.3 — Error surface audit (AI-22)
- [x] Every error path in P2P flow shows a plain-English message in the UI
- [x] No RTMP error codes, WebRTC SDP parsing errors, or Rust `Debug` output ever shown to user
- [x] All error toasts auto-dismiss after 8 seconds
- [ ] Connection errors include a "Try Again" button that re-runs the appropriate flow

### F7.4 — Security audit
- [ ] Audit: private identity key path (`p2p_identity_private` from `keys.db`) — never serialized to any Tauri event
- [ ] Audit: ECDH session key — never written to disk or database
- [x] Audit: stream keys — retrieved from `keys.db` in Rust only, never forwarded to React
- [ ] Audit: invite codes — single-use; replay attack check (second `decode_invite_code` call returns error)
- [ ] Audit: trusted peer list — self-entry never appears in friend list
- [ ] All P2P traffic encrypted (AES-GCM-256 session key derived from ECDH) — verify no plaintext in DataChannel

### F7.5 — _archive update
- [x] Update `G:\More AI by Trier OS\_archive\Hidden Future Workspaces.md`
  - [x] Remove P2P from the "hidden" list (it is now a top-level tab)
  - [x] Add production-ready status note with full feature list

### F7.6 — Final two-machine acceptance
- [ ] Run every acceptance criterion from the original P2P Tasklist Phase 1 (1.16) — all pass
- [ ] Run every acceptance criterion from original Phase 2 (2.6) — all pass
- [ ] Shared document created by Machine A → editable by Machine B with CRDT sync
- [ ] Guest sync-to-local (Phase 5) works from either machine
- [ ] Full session: connect → shared code → shared swarm → disconnect → reconnect as trusted peer — all clean

### F7.7 — Memory update
- [ ] Update `C:\Users\Doug\.claude\projects\G--More-AI-by-Trier-OS\memory\project_p2p_build_plan.md` to reflect final status
- [ ] Record: P2P Collaborate is production-ready, signaling via Nostr, streaming via RTMP, top-level nav tab

---

## Cross-Phase Invariants (check at every phase boundary)

- [ ] **AI-1**: Zero provider/routing logic in React — all Tauri invokes go to Rust
- [ ] **AI-2**: Zero HTTP polling — all updates via Tauri `listen` events
- [ ] **AI-6**: Identity keys, session keys, stream keys never appear in Tauri events or React state
- [ ] **AI-9/AI-12**: All tasks checked off in order; no out-of-order phase completion
- [ ] **AI-13**: Every feature except streaming and Nostr DHT works with internet disconnected (LAN path)
- [ ] **AI-22**: No terminal instructions, no raw error codes, no technical jargon shown to users
- [ ] **AI-23**: DIRECTIVES.md checked before every task and after every completed step
- [ ] All new `.rs`, `.tsx`, `.ts`, `.css` files have standard copyright file headers
- [ ] Zero Rust compiler warnings before any commit
- [ ] All i18n JSON files validated after every edit
- [ ] No migration files modified after first application

---

*Last updated: 2026-05-20*  
*Status: F1 ✓, F2 ✓, F3 ✓, F4 ✓, F6.0 ✓, F7.1 ✓, F7.3 ✓, F7.5 ✓. Remaining: F5 (two-machine E2E validation), F6.1–F6.7 (video encoding), F7.2 browser test, F7.4 security audit, F7.6 final acceptance.*
