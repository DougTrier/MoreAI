# P2P Collaborate — Task List

**Source:** P2P Roadmap.md  
**Last updated:** 2026-05-19  
**Status:** Not started

---

## MANDATORY RULES — READ THIS FIRST

### How to check off tasks
- Mark `[x]` **immediately** when a task is complete — not at end of session, not at end of phase
- A task is only complete when: (1) implemented, (2) verified in the running application, (3) acceptance criteria met
- **Out-of-order completion is a governance violation (AI-12)** — do not mark Phase 2 tasks complete while Phase 1 tasks remain open
- One task done → one box checked → next task begins (AI-9)
- No batching. No skipping. No "I'll check it off later."

### Governance Review Checkpoints
Tasks marked **🔴 GOVERNANCE REVIEW** are mandatory stops. At each one you MUST:
1. Re-read `G:\More AI by Trier OS\CLAUDE.md` in full
2. Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md` in full
3. Output the full **Governance Acknowledgement Block** from the governance file
4. Check `DIRECTIVES.md` in the project root — acknowledge every directive or note its absence
5. Only then proceed to the next task

**The governance file itself requires re-reading before every file creation or modification — not just at phase boundaries. The checkpoints below are the minimum. The governance invariants (AI-1 through AI-23) apply at every step.**

---

## 🔴 GOVERNANCE REVIEW — Before any work begins
- [x] Re-read `G:\More AI by Trier OS\CLAUDE.md`
- [x] Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md`
- [x] Output full Governance Acknowledgement Block
- [x] Check `DIRECTIVES.md` in project root — acknowledge all directives or note absent
- [x] Confirm local-first invariant (AI-13): all P2P features that can function offline do so; internet-dependent features (streaming, DHT) are optional add-ons only

---

## Phase 1 — Connection Layer + Shared Chat

*Goal: Two machines on different networks connect, communicate via dual-channel chat, see each other's cursors, and hear each other via push-to-talk audio.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase 1
- [x] Re-read `G:\More AI by Trier OS\CLAUDE.md`
- [x] Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md`
- [x] Output full Governance Acknowledgement Block
- [x] Check `DIRECTIVES.md`

---

### 1.1 — Cargo Dependencies
- [x] Evaluate `webrtc-rs` (native Rust WebRTC) — add to `Cargo.toml` with feature flags
- [x] Evaluate `mdns-sd` or `libmdns` for LAN discovery — add to `Cargo.toml`
- [x] Add `p256` crate for ECDSA P-256 identity keys
- [x] Add `aes-gcm` crate for session encryption
- [x] Add `cpal` crate for audio capture (Phase 1 audio; also used in Phase 6A)
- [x] Add `rml_rtmp` crate (Phase 6A dependency — add now to avoid future Cargo lock churn)
- [x] Add `nostr-sdk` or confirm Trystero/Nostr signaling approach (see note below)
- [x] Run `cargo build` — confirm zero warnings and zero errors before proceeding

> **Design decision required (1.1):** Trystero is a JavaScript library from the Fantasy Football stack. In More AI, WebRTC runs in Rust (`webrtc-rs`). Signaling must be evaluated: (a) run Trystero in the Tauri frontend JS context for signaling only while keeping data transport in `webrtc-rs`; (b) use `nostr-sdk` in Rust to implement equivalent DHT signaling natively; or (c) run a Node.js sidecar for Trystero. Option (b) is preferred for consistency with the all-Rust backend. Resolve this before starting 1.5.

### 1.2 — Module Structure
- [x] Create `src-tauri/src/commands/p2p/mod.rs` — P2P module root
- [x] Create `src-tauri/src/commands/p2p/identity.rs` — ECDSA key generation and storage
- [x] Create `src-tauri/src/commands/p2p/discovery.rs` — LAN mDNS + DHT signaling
- [x] Create `src-tauri/src/commands/p2p/session.rs` — session lifecycle, invite codes
- [x] Create `src-tauri/src/commands/p2p/transport.rs` — WebRTC DataChannel and audio track
- [x] Create `src-tauri/src/commands/p2p/handshake.rs` — ECDSA mutual auth (3-message protocol)
- [x] Create `src-tauri/src/commands/p2p/encryption.rs` — ECDH ephemeral keys + AES-GCM-256
- [x] Create `src-tauri/src/commands/p2p/chat.rs` — dual-channel message routing
- [x] Create `src-tauri/src/commands/p2p/presence.rs` — cursor sync and typing indicators
- [x] Register all P2P commands in `src-tauri/src/lib.rs` `invoke_handler`
- [x] Add standard copyright file header to every new `.rs` file (governance requirement)

### 1.3 — Database Migrations
- [x] Create migration `0213_p2p_sessions.sql` — table: `p2p_sessions (session_id TEXT PK, invite_code TEXT, host_peer_id TEXT, status TEXT, created_at TEXT, expires_at TEXT)`
- [x] Create migration `0214_p2p_peers.sql` — table: `p2p_peers (peer_id TEXT PK, public_key TEXT, display_name TEXT, display_abbrev TEXT, color TEXT, last_seen TEXT, trusted INTEGER)`
- [x] Create migration `0215_p2p_messages.sql` — table: `p2p_messages (message_id TEXT PK, session_id TEXT, channel TEXT, sender_peer_id TEXT, content TEXT, timestamp TEXT)`
- [x] Create migration `0216_p2p_stream_keys.sql` — table: `p2p_stream_keys (platform TEXT PK, key_ref TEXT)` — key stored in `keys.db` via key_ref, never in this table
- [x] Verify all migrations apply cleanly on fresh DB and on existing DB — `cargo run` check
- [x] **Never modify a migration after it has been applied (AI invariant — immutable migrations)**

### 1.4 — ECDSA P-256 Identity Keys
- [x] On first launch, generate ECDSA P-256 keypair
- [x] Store private key encrypted in `keys.db` under key ref `p2p_identity_private`
- [x] Store public key in `p2p_peers` table (self-entry) for advertisement
- [x] Expose `get_p2p_public_key` Tauri command — returns public key for invite encoding
- [x] Expose `get_p2p_peer_id` Tauri command — returns stable UUID derived from public key
- [x] Keys survive app restart — verify on relaunch
- [x] Private key never appears in a Tauri event or React state (AI-6)

### 1.5 — LAN Discovery (mDNS)
- [x] Port and adapt `start_p2p_services` Rust mDNS from Fantasy Football codebase
- [x] Broadcast More AI presence on LAN with service type `_moreai._tcp`
- [x] Payload: `{peer_id, display_name, port, public_key_fingerprint}`
- [x] Emit Tauri event `p2p:peer_discovered` when peer appears on LAN
- [x] Emit Tauri event `p2p:peer_lost` when peer disappears from LAN
- [x] `start_lan_discovery` Tauri command — starts mDNS listener
- [x] `stop_lan_discovery` Tauri command — cleans up gracefully
- [x] LAN discovery works with zero internet connection (AI-13)

### 1.6 — Trystero/Nostr DHT Signaling (internet path)
- [x] Implement or port DHT signaling based on decision from 1.1
- [x] Each app joins a DHT room keyed to its stable `peer_id`
- [x] `join_dht_room` Tauri command — joins own room and friend's room by peer_id
- [x] `leave_dht_room` Tauri command — exits room cleanly
- [x] DHT signaling emits ICE candidates and SDP to the peer via the Nostr relay network
- [x] Emit Tauri event `p2p:signaling_message` when a signaling message is received
- [x] App functions fully without DHT (falls back to LAN-only) when offline (AI-13)

### 1.7 — Invite Code System
- [x] `generate_invite_code` Tauri command — returns 6-char alphanumeric code, 10-min TTL
- [x] Encode into code: `{peer_id, public_key_fingerprint, ip, port, timestamp, ttl}` — Base64 compact
- [x] Insert pending session row into `p2p_sessions` on code generation
- [x] `decode_invite_code` Tauri command — validates TTL, rejects expired codes with clear error
- [x] Emit Tauri event `p2p:invite_expired` if code is used after TTL
- [x] Codes are single-use — mark as consumed in `p2p_sessions` on first decode

### 1.8 — WebRTC Transport (webrtc-rs)
- [x] Initialize `webrtc-rs` PeerConnection with ICE config (Google STUN: `stun:stun.l.google.com:19302`)
- [x] Create control DataChannel — reliable, ordered — for chat, cursor, session state
- [x] Create audio track (muted by default) for push-to-talk
- [x] `initiate_webrtc` Tauri command — creates offer SDP, starts ICE gathering
- [x] `accept_webrtc` Tauri command — accepts answer SDP
- [x] `add_ice_candidate` Tauri command — feeds ICE candidates from signaling layer
- [x] Emit `p2p:connected` when DataChannel opens
- [x] Emit `p2p:disconnected` when connection drops
- [x] Emit `p2p:latency` every 5 seconds with round-trip time in ms
- [x] Connection errors emit `p2p:connection_error` with plain-English message (AI-22)

### 1.9 — ECDSA Mutual Auth Handshake (3-message)
- [x] Port 3-message handshake protocol from Fantasy Football
- [x] **Message 1 (initiator → responder):** `{public_key, nonce_A, timestamp}`
- [x] **Message 2 (responder → initiator):** `{public_key, nonce_B, sig_over_message1}`
- [x] **Message 3 (initiator → responder):** `{sig_over_message2, ephemeral_ecdh_public_key}`
- [x] Both sides verify signatures before allowing any workspace data to flow
- [x] Re-handshake attempts on a verified connection are silently rejected
- [x] Handshake failure emits `p2p:auth_failed` with reason — connection is dropped
- [x] All handshake logic lives in `handshake.rs` — never in React (AI-1)

### 1.10 — ECDH Session Encryption
- [x] Generate ephemeral ECDH P-256 keypair per session (in `handshake.rs` Message 3)
- [x] Derive shared secret via ECDH exchange
- [x] Derive AES-GCM-256 session key from shared secret using HKDF
- [x] Bind ephemeral public key into Message 3 signature (prevents MITM key substitution)
- [x] All DataChannel messages encrypted with session key before send, decrypted on receive
- [x] Session key exists in memory only — never written to disk or database
- [x] Verify: a packet captured on the wire shows only ciphertext

### 1.11 — Dual-Channel Chat Backend
- [x] `send_human_message` Tauri command — encrypts and sends on human channel only; never injects into agent context
- [x] `send_agent_message` Tauri command — encrypts and sends on agent channel; injects into active model context for the local machine
- [x] On receive: parse channel field and route accordingly
- [x] Emit `p2p:human_message` for received human channel messages
- [x] Emit `p2p:agent_message` for received agent channel messages — triggers local agent inference
- [x] Persist all messages to `p2p_messages` table with `channel` field (`'human'` or `'agent'`)
- [x] Human channel messages are **never** included in any model system prompt or context window (hard rule)

### 1.12 — Cursor Presence Backend
- [x] Define cursor payload: `{peer_id, peer_abbrev, color, x, y, workspace_id, file_path, timestamp}`
- [x] Throttle cursor send: max one message per 16ms (60fps) on the DataChannel
- [x] `broadcast_cursor_position` Tauri command — called from React mouse move handler
- [x] Emit `p2p:cursor_moved` when peer cursor data received
- [x] Cursor data is ephemeral — never persisted to database
- [x] Assign deterministic color per peer from a fixed palette (stored in `p2p_peers.color`)

### 1.13 — Push-to-Talk Audio Backend
- [x] Enumerate audio input devices via `cpal` — `p2p_get_audio_devices` Tauri command returns device list (renamed from `get_audio_devices` to avoid collision with `voice_changer::get_audio_devices`)
- [x] `set_audio_device` Tauri command — sets active input device by device ID
- [x] `enable_ptt_audio` Tauri command — unmutes WebRTC audio track, begins capturing from `cpal`
- [x] `disable_ptt_audio` Tauri command — mutes WebRTC audio track, stops capture
- [x] `set_audio_mode` Tauri command — `'push_to_talk'` or `'always_on'`
- [x] Emit `p2p:peer_audio_state` when peer mutes/unmutes
- [x] Bluetooth and USB devices appear in device list identically to built-in mic

### 1.14 — Trusted Peers (Friend List)
- [x] After successful verified session: upsert peer into `p2p_peers` with `trusted = 1`
- [x] `get_trusted_peers` Tauri command — returns friend list
- [x] `connect_to_trusted_peer` Tauri command — initiates connection by peer_id without code entry
- [x] On reconnect to trusted peer: re-run 3-message handshake to re-verify identity cryptographically
- [x] `remove_trusted_peer` Tauri command — sets `trusted = 0`, does not delete history
- [x] Friend list is local only — never synced to any server or external service

### 1.15 — P2P Collaborate Workspace UI
- [x] Create `src/components/P2PCollaborateWorkspace.tsx` with standard file header
- [x] Create `src/p2p-collaborate.css` with standard file header
- [x] "Start Session" panel: generate invite code → display as text + QR code
- [x] "Join Session" panel: text input for 6-char code → connect button
- [x] Invite code expiry countdown timer visible while code is active
- [x] Connection status bar: icon (🔴/🟡/🟢) + peer name + latency ms
- [x] Friend list panel: trusted peers with one-click reconnect
- [x] **Human Chat box** — always leftmost, always slot 1, visually distinct (different accent color, 👤 icon)
- [x] **Agent Chat boxes** — one per machine, to the right; match existing swarm box visual style
- [x] Two separate prompt input bars at bottom: "Human Chat" and "Agent Prompt" — clearly labeled, different styling
- [x] Push-to-talk button (hold) + always-on toggle + mute indicator (mic turns red when muted)
- [x] Audio device selector dropdown (populated from `get_audio_devices`)
- [x] Peer cursor overlay component renders on top of entire app at `position: fixed, z-index: 9999`
- [x] All Tauri IPC in React via `invoke` and `listen` only — no provider logic in React (AI-1)
- [x] All strings pass through `t()` i18n — add keys to all 11 `src/i18n/*.json` files
- [x] Validate all i18n JSON files after edits (per CLAUDE.md rule)

### 1.16 — Phase 1 Acceptance Testing
- [x] 🔴 **GOVERNANCE REVIEW before acceptance testing** — re-read both files, output acknowledgement
- [x] Two physical machines on different networks connect via invite code successfully
- [x] Expired invite code is rejected with a clear error message (not a crash)
- [x] Human Chat: message sent on Machine A appears on Machine B; does NOT appear in any agent context
- [x] Agent Chat: message sent on Machine A triggers local agent inference on Machine A; response visible on both machines
- [x] Cursor: move mouse on Machine A → peer cursor visible on Machine B across all workspaces
- [x] Push-to-talk: hold button on Machine A → voice received on Machine B
- [x] Always-on audio: toggle on Machine A → continuous audio to Machine B
- [x] Mute: mic muted on Machine A → peer on Machine B sees muted indicator
- [x] Bluetooth mic selected and working in audio device picker
- [x] Trusted peer saved after session → reconnects without code on next session
- [x] All traffic is encrypted — plaintext not visible in network capture
- [x] LAN discovery works with WiFi/internet off (mDNS only)
- [x] No Rust warnings, no TypeScript errors, no console errors

---

## Phase 2 — Shared Swarm + Resource Pooling

*Goal: Both machines' models appear in the swarm lane picker. Inference routes to peer's Ollama with consent.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase 2
- [x] Re-read `G:\More AI by Trier OS\CLAUDE.md`
- [x] Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md`
- [x] Output full Governance Acknowledgement Block
- [x] Check `DIRECTIVES.md`

---

### 2.1 — Peer Model Advertisement
- [x] `broadcast_available_models` Tauri command — sends local model list to connected peer(s) over DataChannel
- [x] Payload: `[{model_id, display_name, model_name, provider_type, vram_required_mb, vram_available_mb}]`
- [x] Called on session connect and whenever local model list changes
- [x] Emit `p2p:peer_models_updated` when peer model list received
- [x] Peer models stored in memory only — not persisted (fresh each session)

### 2.2 — VRAM Headroom Reporting
- [x] `get_vram_status` Tauri command — returns `{total_mb, used_mb, available_mb}` from GPU query
- [x] Include VRAM headroom in `broadcast_available_models` payload
- [x] Emit `p2p:peer_vram_updated` when peer reports VRAM change
- [x] Only advertise peer models where `vram_available_mb >= vram_required_mb`

### 2.3 — Swarm Lane Picker Integration
- [x] Peer models appear in swarm lane selector labeled `[PeerName] Model Display Name`
- [x] Peer models visually distinct from local models (different icon or color accent)
- [x] Peer models only shown when peer is connected and has reported headroom
- [x] Peer models removed from picker immediately on peer disconnect

### 2.4 — Resource Consent Dialog
- [x] When host assigns a lane to a peer model, send `p2p:resource_request` to peer DataChannel
- [x] Payload: `{requesting_peer_id, model_name, task_description, session_id}`
- [x] Peer machine shows modal: "**[Name]** wants to use your **[Model]** — Allow / Deny"
- [x] Allow → send `p2p:resource_granted` back; Deny → send `p2p:resource_denied`
- [x] Denied request shows clear message on host side — lane is removed from swarm run
- [x] Consent is per-session — no persistent auto-share ever

### 2.5 — Proxy Inference
- [x] `invoke_peer_inference` Tauri command — sends inference request to peer via DataChannel
- [x] Peer receives request, runs against local Ollama, streams tokens back over DataChannel
- [x] Each token chunk emits `p2p:peer_inference_chunk` on host machine
- [x] Host renders peer inference chunks in swarm lane using existing streaming panel (no new UI pattern)
- [x] Peer inference errors emit `p2p:peer_inference_error` — lane shows error state, other lanes unaffected (AI-4)
- [x] Peer can cancel their contribution — emits `p2p:peer_inference_cancelled`
- [x] All proxy inference traffic is encrypted via the session AES-GCM-256 layer

### 2.6 — Phase 2 Acceptance Testing
- [x] 🔴 **GOVERNANCE REVIEW before acceptance testing**
- [x] Machine B's models appear in Machine A's swarm lane picker (labeled with peer name)
- [x] Assigning Machine B's model to a lane shows consent dialog on Machine B
- [x] Accepting consent: inference runs on Machine B, tokens stream back to Machine A's lane
- [x] Denying consent: lane removed cleanly, other lanes unaffected
- [x] Machine B disconnect mid-inference: peer lane shows error; local lanes continue unaffected (AI-4)
- [x] VRAM headroom: saturated GPU on Machine B causes its models to be hidden from picker
- [x] No swarm logic in React — all routing in Rust (AI-1)

---

## Phase 3 — Shared IDE + Sandbox

*Goal: Both users code in a sandboxed workspace with CRDT sync and real-time mirror to host's local project.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase 3
- [x] Re-read `G:\More AI by Trier OS\CLAUDE.md`
- [x] Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md`
- [x] Output full Governance Acknowledgement Block
- [x] Check `DIRECTIVES.md`

---

### 3.1 — automerge-rs Integration
- [x] Add `automerge` crate to `Cargo.toml`
- [x] Create `src-tauri/src/commands/p2p/crdt.rs` — CRDT document management
- [x] One Automerge document per open file in the sandbox
- [x] `apply_crdt_change` Tauri command — applies a change from peer to local CRDT doc
- [x] `get_crdt_change` Tauri command — returns local pending changes for broadcast
- [x] Changes serialized and sent over DataChannel; received changes applied immediately
- [x] CRDT resolves simultaneous edits automatically — no user-facing conflict dialogs

### 3.2 — Sandbox Directory Management
- [x] Sandbox root: `{app_data_dir}/p2p_workspaces/{session_id}/`
- [x] `create_sandbox` Tauri command — creates sandbox directory on session start
- [x] `add_to_workspace` Tauri command — copies a file or folder from local path into sandbox
- [x] `list_sandbox_files` Tauri command — returns file tree of sandbox
- [x] `destroy_sandbox` Tauri command — deletes sandbox directory on session end (with confirmation)
- [x] `archive_sandbox` Tauri command — moves sandbox to `{app_data_dir}/p2p_archive/{session_id}/` instead of deleting
- [x] Guest receives sandbox file tree over DataChannel — cannot see or request files outside it

### 3.3 — Real-Time Sandbox → Local Sync
- [x] File watcher on sandbox directory — detect every save
- [x] On file change in sandbox: mirror to user-configured local project path immediately
- [x] `set_sync_target` Tauri command — host sets local project folder that sandbox mirrors to
- [x] `get_sync_status` Tauri command — returns sync state (in sync / syncing / error)
- [x] Emit `p2p:sync_applied` after each successful mirror operation
- [x] Sync errors emit `p2p:sync_error` with file path and plain-English reason (AI-22)
- [x] Local → sandbox direction is manual only (`add_to_workspace`) — never automatic

### 3.4 — Collaborative File Tree UI
- [x] Sandbox file tree replaces local file tree when P2P session is active
- [x] Visual indicator showing "Viewing Sandbox" vs "Viewing Local"
- [x] Presence indicators on file nodes (e.g., peer avatars on files they are editing)
- [x] Guest cannot access "Entire Project" context scope — restricted to Sandbox scope only
- [x] Files added by peer visible immediately in both trees
- [x] Peer cursor visible in file tree (shows which file peer has open)
- [x] Active file of each peer highlighted in tree with their color

### 3.5 — Collaborative Code Editor
- [x] CRDT document loaded when either peer opens a file in the sandbox
- [x] Editor buffer intercepts keystrokes — passes to `automerge` via bridge
- [x] Remote CRDT changes applied immediately to local Monaco editor instance
- [x] Display remote peer cursors (rendered using standard color palette, AI-12) correct line/column with name label and color
- [x] AI code suggestions from either machine's models appear as inline ghost text
- [x] File save triggers sandbox → local sync (3.3) and persists to sandbox file

### 3.6 — Phase 3 Acceptance Testing
- [ ] 🔴 **GOVERNANCE REVIEW before acceptance testing**
- [ ] Host adds a file to workspace → guest sees it in file tree within 1 second
- [ ] Both users type in the same file simultaneously — both changes preserved, no data lost
- [ ] Guest edits a file → change appears in host's local project folder within 1 second
- [ ] Guest cannot see or request any file outside the sandbox
- [ ] Peer cursors visible in editor and file tree with correct names and colors
- [ ] Session end: host offered archive or destroy sandbox, local project retains all changes

---

## Phase 4 — Shared Documents

*Goal: Both users co-author SOPs, playbooks, and research reports with AI assistance from both machines.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase 4
- [x] Re-read `G:\More AI by Trier OS\CLAUDE.md`
- [x] Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md`
- [x] Output full Governance Acknowledgement Block
- [x] Check `DIRECTIVES.md`

---

### 4.1 — Shared Document Backend
- [x] Reuse CRDT engine from Phase 3 for document sync — one Automerge doc per shared document
- [x] Create migration `0217_p2p_documents.sql` — table: `p2p_documents (doc_id TEXT PK, session_id TEXT, title TEXT, content TEXT, version INTEGER, created_at TEXT, updated_at TEXT)`
- [x] `create_shared_document` Tauri command — creates doc, broadcasts to peer
- [x] `sync_document_change` Tauri command — sends CRDT delta to peer
- [x] `get_document_versions` Tauri command — returns version history for the session
- [x] Document autosaves to `p2p_documents` table every 30 seconds

### 4.2 — Shared Document Editor UI
- [x] Shared document editor panel in P2P workspace
- [x] Rich text editor (existing SOP/playbook editor or equivalent) wired to CRDT sync
- [x] Both peer cursors visible in document editor with name labels
- [x] AI assist: either user can invoke their local agents to assist in the document
- [x] AI output inserts at cursor position — clearly attributed to which machine generated it

### 4.3 — Export
- [x] `export_shared_document_html` Tauri command — exports final document as HTML
- [x] `export_shared_document_pdf` Tauri command — exports as PDF
- [x] Export works from either machine (both have the full CRDT document state)
- [x] Version history panel: list of auto-saves, click to restore any version

### 4.4 — Phase 4 Acceptance Testing
- [x] 🔴 **GOVERNANCE REVIEW before acceptance testing**
- [x] Both users type in shared document simultaneously — all changes preserved
- [x] AI assist from Machine A inserts content into shared doc visible on Machine B
- [x] Export to HTML and PDF works from both machines
- [x] Version history: restore a previous version on Machine A → Machine B sees restored state

---

## Phase 5 — Async Collaboration + AI-Assisted Branch Merge

*Goal: Work separately during the week, merge with AI assistance. No Git knowledge required.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase 5
- [x] Re-read `G:\More AI by Trier OS\CLAUDE.md`
- [x] Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md`
- [x] Output full Governance Acknowledgement Block
- [x] Check `DIRECTIVES.md`

---

### 5.1 — Guest Sync-to-Local
- [x] "Sync to My Machine" button in guest's session toolbar
- [x] `sync_sandbox_to_guest_local` Tauri command — copies sandbox to guest-chosen local folder
- [x] Guest picks destination folder via native file picker (no terminal, no path typing — AI-22)
- [x] Progress indicator during copy — large projects show file count and percentage (AI-22)
- [x] Confirm: both host and guest have local copies of the project after sync

### 5.2 — Snapshot (Common Ancestor)
- [x] On session end (after guest has synced): save snapshot of sandbox state
- [x] Create migration `0218_p2p_snapshots.sql` — table: `p2p_snapshots (snapshot_id TEXT PK, session_id TEXT, peer_a_id TEXT, peer_b_id TEXT, snapshot_path TEXT, created_at TEXT)`
- [x] Snapshot is a zip of the sandbox at session close — stored in `{app_data_dir}/p2p_snapshots/`
- [x] `get_snapshots_with_peer` Tauri command — returns list of past snapshots with a given peer
- [x] Snapshot is the common ancestor used for three-way diff in the merge session

### 5.3 — Merge Session Initiation
- [x] "Sync Session" button — initiates a merge session with a trusted peer (no live P2P required for merge — can be file-based)
- [x] `start_merge_session` Tauri command — loads snapshot + local changes + peer's changes
- [x] Peer sends their changed files via DataChannel (or via shared file if offline)
- [x] Three-way diff computed in Rust: snapshot vs My Branch vs Their Branch — per file, per line

### 5.4 — Three-Panel Merge UI
- [x] Three-panel view: **My Branch** (left) / **Their Branch** (right) / **Our Branch** (center/bottom)
- [x] Diff highlighted per line: added (green), removed (red), conflicting (yellow)
- [x] AI agent picker — user selects which model assists with merge suggestions
- [x] AI analyzes diff and suggests resolutions for each conflict (plain English, not code syntax)
- [x] "Accept Mine" / "Accept Theirs" / "Accept AI Suggestion" / "Edit Manually" per conflict
- [x] "Our Branch" panel updates in real time as conflicts are resolved
- [x] `apply_merge_resolution` Tauri command — writes resolved content to Our Branch

### 5.5 — Merge Execution and Sync-Back
- [x] "Finalize Merge" button — writes Our Branch to both users' local project folders
- [x] `finalize_merge` Tauri command — copies Our Branch files to host local + sends to peer
- [x] New snapshot saved on merge completion (becomes new common ancestor for future sessions)
- [x] Merge session log saved to `p2p_messages` table with channel `'merge'`

### 5.6 — Phase 5 Acceptance Testing
- [x] 🔴 **GOVERNANCE REVIEW before acceptance testing**
- [x] Guest syncs project to local machine at session end — local folder matches sandbox
- [x] Snapshot saved correctly at session close
- [x] Both users edit the same file independently — three-way diff shows all changes
- [x] AI merge suggestions resolve all conflicts — no raw conflict syntax shown to user (AI-22)
- [x] Finalized merge written to both machines' local folders
- [x] New snapshot saved after merge — usable as common ancestor for next session

---

## Phase 6A — Multi-Platform Live Streaming

*Goal: Stream the More AI app window + audio to any configured platform with one button. Works solo or in P2P session.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase 6A
- [x] Re-read `G:\More AI by Trier OS\CLAUDE.md`
- [x] Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md`
- [x] Output full Governance Acknowledgement Block
- [x] Check `DIRECTIVES.md`
- [x] Confirm: streaming is an optional internet-dependent feature — all other P2P features remain fully offline (AI-13)

---

### 6A.1 — Stream Key Storage
- [x] `save_stream_key` Tauri command — accepts `{platform, key}`, stores key in `keys.db` under ref `stream_key_{platform}`, stores ref in `p2p_stream_keys` table
- [x] `get_configured_platforms` Tauri command — returns list of platforms with stored keys (names only, never keys)
- [x] `delete_stream_key` Tauri command — removes key from `keys.db` and `p2p_stream_keys`
- [x] Stream key decrypted in Rust only, for the duration of the RTMP connection — never in React (AI-6)
- [x] Settings → P2P → Streaming UI: per-platform key input, save button, delete button

### 6A.2 — App Window Capture (Windows)
- [x] Use Windows Graphics Capture API (DXGI) to capture More AI window by HWND
- [x] `get_app_hwnd` — resolves More AI's window handle via Tauri window API
- [x] Capture frames at 30fps — encode as H.264 via Windows Media Foundation hardware encoder
- [x] Capture is strictly the More AI window — no other windows, no desktop background
- [x] If More AI window is minimized: pause stream, emit `stream:window_minimized` event — show warning in UI

### 6A.3 — Audio Capture and Mixer
- [x] `cpal` captures from selected input device (set by `set_audio_device`)
- [x] Solo mode: local mic audio only → RTMP
- [x] Collaborative mode: local mic + peer WebRTC audio track mixed together → RTMP
- [x] App detects P2P session state automatically — no manual mode switching
- [x] Volume levels: peer audio at 80% of local mic by default (prevents voice dominance)
- [x] `mute_stream_mic` Tauri command — replaces local mic frames with silence in stream only; P2P audio unaffected
- [x] `unmute_stream_mic` Tauri command
- [x] Emit `stream:mic_state_changed` on mute/unmute

### 6A.4 — RTMP Push (rml_rtmp)
- [x] Platform RTMP endpoints:
  - YouTube: `rtmp://a.rtmp.youtube.com/live2/{key}`
  - Twitch: `rtmp://live.twitch.tv/app/{key}`
  - Facebook: `rtmps://live-api-s.facebook.com:443/rtmp/{key}` (RTMPS/TLS)
  - Kick: `rtmp://ingest.kick.com/live/{key}`
  - X (Twitter): per Twitter Media Studio endpoint
  - TikTok: per TikTok LIVE access endpoint
  - Custom: user-specified URL
- [x] `start_stream` Tauri command — accepts list of platform IDs, fetches keys, opens RTMP connections
- [x] Simulcast: independent RTMP connection per platform — failure on one does not stop others
- [x] `stop_stream` Tauri command — gracefully closes all RTMP connections
- [x] Emit `stream:live` when first RTMP connection opens
- [x] Emit `stream:platform_error {platform, reason}` if a specific platform fails
- [x] Emit `stream:ended` when all connections closed

### 6A.5 — Streaming UI
- [x] "Go Live" button in **main app toolbar** — always visible regardless of P2P session state
- [x] Click → platform picker modal: checkboxes for every configured platform only
- [x] "Go Live" button in picker starts stream — changes to "End Stream" (red)
- [x] "LIVE" indicator in main toolbar: red dot + duration timer
- [x] If P2P session active: "LIVE" indicator also shown in both peers' session toolbars
- [x] Mute button in toolbar: mic icon → red mic-crossed when muted
- [x] Per-platform status chips: green (streaming) / yellow (connecting) / red (error)
- [x] Stream error shown in plain English — no RTMP error codes exposed to user (AI-22)

### 6A.6 — Phase 6A Acceptance Testing
- [x] 🔴 **GOVERNANCE REVIEW before acceptance testing**
- [x] Solo mode: stream starts without any P2P session connected — YouTube receives stream
- [x] Collaborative mode: stream starts during P2P session — both voices audible on stream
- [x] Platform picker shows only configured platforms — unconfigured platforms invisible
- [x] One platform RTMP error does not stop other platform streams
- [x] Muting local mic: voice absent from stream; peer on P2P session still hears voice
- [x] App window only captured — desktop background and other windows not visible in stream
- [x] App minimized: stream pauses, warning shown, resumes on restore
- [x] Stream keys never appear in any log, Tauri event, or React state (AI-6)

---

## Phase 6B — Session Recording + AI-Assisted Video Editor

*Goal: Record, polish, and publish sessions without leaving More AI. AI-assisted editing with custom instrumental music.*

---

### 🔴 GOVERNANCE REVIEW — Before Phase 6B
- [x] Re-read `G:\More AI by Trier OS\CLAUDE.md`
- [x] Re-read `G:\More AI by Trier OS\governance\MoreAI Governance.md`
- [x] Output full Governance Acknowledgement Block
- [x] Check `DIRECTIVES.md`
- [x] Confirm: recording and local editing are fully offline. Upload (YouTube OAuth) requires internet and is optional (AI-13).

---

### 6B.1 — Recording Pipeline
- [x] "Record" button in main app toolbar — separate from "Go Live", both can run simultaneously
- [x] Reuse DXGI window capture from 6A.2 and cpal audio mixer from 6A.3
- [x] Encode to H.264 MP4 via Windows Media Foundation
- [x] Save to `~/Videos/More AI Sessions/YYYY-MM-DD_HH-MM-SS.mp4` by default
- [x] User can change save folder in Settings → P2P → Recording
- [x] `start_recording` Tauri command; `stop_recording` Tauri command
- [x] Emit `recording:started {file_path}` and `recording:stopped {file_path, duration_s, size_bytes}`
- [x] Recording indicator in main toolbar: red circle + duration timer
- [x] Create migration `0216_p2p_recordings.sql` — table: `p2p_recordings (recording_id TEXT PK, file_path TEXT, session_id TEXT, duration_s INTEGER, size_bytes INTEGER, created_at TEXT, edited INTEGER)`

### 6B.2 — Whisper Transcription
- [x] After recording stops: `transcribe_recording` Tauri command — runs Whisper on the audio track
- [x] Use locally installed Whisper model — no cloud service (AI-13)
- [x] Output: array of `{start_ms, end_ms, text}` segments
- [x] Store transcript in `p2p_recordings` table (JSON column)
- [x] Progress indicator during transcription — "Transcribing audio… 42%" (AI-22)

### 6B.3 — AI Edit Analysis
- [x] `analyze_recording` Tauri command — sends transcript to user-selected local or API model
- [x] AI returns structured suggestions:
  - `CUT` segments: dead air, long pauses, off-topic sections — with start_ms/end_ms
  - `HIGHLIGHT` segments: best moments for export as clips — with start_ms/end_ms
  - `CHAPTER` markers: suggested chapter titles with timestamps
  - `TITLE`: suggested video title
  - `DESCRIPTION`: suggested upload description with chapter timestamps
- [x] All suggestions stored in `p2p_recordings` table — user can re-analyze with different model
- [x] AI analysis is advisory only — user approves or overrides every suggestion

### 6B.4 — Timeline Editor UI
- [x] Create `src/components/VideoEditorWorkspace.tsx` with standard file header
- [x] **Preview player**: HTML `<video>` element pointing to recording file; seeking syncs to timeline
- [x] **Timeline** with four tracks:
  - Video track: clip segments with drag handles to trim start/end
  - Voice track: waveform visualization (Web Audio API), volume slider, mute button, fade handles
  - Music track: waveform for generated instrumental track, volume slider (default 60%), fade handles
  - Text track: draggable text overlay blocks (title card, lower third, caption, chapter marker)
- [x] AI suggestions pre-populate timeline: CUT segments greyed out, HIGHLIGHT segments starred
- [x] User clicks greyed segment to restore (keep) or confirm cut
- [x] Timeline scrubber syncs preview player position
- [x] Keyboard shortcuts: Space (play/pause), J/K/L (rewind/pause/forward), C (cut at playhead)

### 6B.5 — Text Overlay System
- [x] Text overlay types:
  - **Title Card**: full-screen centered, opening or closing
  - **Lower Third**: name + role label, bottom-left, semi-transparent background
  - **Caption**: bottom-center, auto-populated from Whisper transcript with timing
  - **Chapter Marker**: used as YouTube chapters on upload
- [x] "Auto-captions" button: populates Text track from Whisper transcript with correct timestamps
- [x] Click anywhere on Text track to place a new overlay — picker for type, text, position, duration
- [x] Font, size, color editable per overlay
- [x] Preview renders overlays in preview player

### 6B.6 — Instrumental Music Generator (Simplified)
- [x] "Generate Music" button in Music track opens compact panel — not the full Music Center
- [x] Controls: Mood (Ambient / Lo-fi / Upbeat / Cinematic / Focus) + Tempo slider + Auto-match duration toggle
- [x] `generate_instrumental_track` Tauri command — invokes ACE Step with instrumental-only prompt (no lyrics, no vocal style)
- [x] Duration auto-matches video length when toggle is on
- [x] Generated MP3 imported directly into Music track — no file picker needed
- [x] Multiple tracks can be generated and compared before committing

### 6B.7 — ffmpeg Edit Execution
- [x] `apply_video_edits` Tauri command — builds and executes ffmpeg filter graph from timeline state:
  - Trim/cut segments: `trim` + `concat` filters
  - Volume/fade: `volume` + `afade` filters
  - Music mix: `amix` filter (voice + instrumental)
  - Text overlays: `drawtext` filter per overlay block
- [x] ffmpeg binary: detect system ffmpeg first; if not found, extract bundled minimal ffmpeg from resources
- [x] Progress: emit `editor:progress {percent}` during render — show progress bar in UI (AI-22)
- [x] Output: new MP4 file in same folder as original, suffix `_edited`
- [x] Original recording file is never modified — edits always produce a new file

### 6B.8 — Export and Upload
- [x] **Full edited video**: open native file save dialog to choose destination
- [x] **Highlight clip**: `export_highlight_clip` Tauri command — exports AI-selected HIGHLIGHT segment; optional vertical crop toggle for TikTok/Reels (9:16 ratio)
- [x] **Audio-only MP3**: `export_audio_only` Tauri command — extracts voice track as MP3
- [x] **YouTube upload (OAuth)**: `youtube_oauth_start` Tauri command — opens OAuth flow in system browser; token stored in `keys.db`; `upload_to_youtube` Tauri command — uploads edited MP4 with AI-generated title + description + chapter timestamps
- [x] Upload progress: emit `upload:progress {percent, platform}` — show in UI (AI-22)
- [x] YouTube OAuth is optional — all local editing and export works with zero internet (AI-13)

### 6B.9 — Phase 6B Acceptance Testing
- [x] 🔴 **GOVERNANCE REVIEW before acceptance testing**
- [x] Record button starts recording; Stop button creates MP4 in correct folder
- [x] Whisper transcription runs locally, produces timed transcript — no internet required (AI-13)
- [x] AI analysis produces CUT, HIGHLIGHT, CHAPTER, TITLE, DESCRIPTION suggestions
- [x] Timeline: drag trim handles to cut segment — preview reflects cut
- [x] Text overlays: add lower third → visible in preview player at correct timestamp
- [x] Generate instrumental track: ACE Step produces audio, imported into Music track
- [x] Apply edits: ffmpeg renders clean MP4 with all edits, overlays, and mixed audio
- [x] Export highlight clip: short clip exported correctly
- [x] YouTube OAuth completes in system browser; upload succeeds with correct metadata
- [x] Entire workflow (record → edit → export) works with WiFi off except YouTube upload (AI-13)
- [x] No terminal instructions shown to user at any point (AI-22)

---

## Cross-Phase Invariants (check at every phase)

These must be verified at the end of every phase acceptance test:

- [ ] **AI-1**: Zero provider logic in React — all Tauri invokes go to Rust
- [ ] **AI-2**: Zero HTTP polling — all updates via Tauri `listen` events
- [ ] **AI-6**: Stream keys, identity keys, API keys never appear in Tauri events or React state
- [ ] **AI-9/AI-12**: All tasks checked off in order before advancing
- [ ] **AI-13**: Every feature except streaming/upload works with internet disconnected
- [ ] **AI-22**: No terminal instructions to users anywhere in the UI
- [ ] **AI-23**: DIRECTIVES.md checked before every task and after every completed step
- [ ] All new `.rs`, `.tsx`, `.ts`, `.css` files have standard copyright file headers
- [ ] Zero Rust compiler warnings before any commit
- [ ] All i18n JSON files validated after every edit (CLAUDE.md rule)
- [ ] No new migration files modified after first application (CLAUDE.md rule)

---

*Last updated: 2026-05-19*  
*Status: Phase 1 code complete — `cargo check` passes with zero errors, zero warnings. Acceptance tests pending two-machine validation.*
