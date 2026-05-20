# P2P Collaborate — Roadmap

**Feature location:** CREATE → P2P Collaborate  
**Current state:** LAN-only preset sharing (fetch + import pipeline configs). Not the vision.  
**Vision:** A Teams-like shared workspace inside More AI — invite a friend, pool resources, work together in real time.

---

## The Vision (as discussed)

Two people on different networks open More AI and enter the same session. From that point:

- **Shared Chat** — both users and their agents are in the same conversation. You can message each other and both machines' AI agents participate in the same thread.
- **Shared IDE** — both users see the same code editor, same file tree. Either person can type, AI suggestions from either machine appear inline.
- **Shared Swarm** — both machines' installed models/agents appear in the same swarm lane picker. A 20-lane swarm can draw 10 lanes from your GPU and 10 from your friend's.
- **Resource Pooling** — inference requests route to whichever machine has available VRAM. If your GPU is saturated, the request goes to your peer's.
- **Shared Documents** — collaborate on SOPs, playbooks, research reports in real time. Both can edit, AI assists both.
- **Session Presence** — see when your peer is typing, which file they have open, what the agent is doing on their side.

Think of it as: *a Teams meeting where the shared screen IS the application, not a window inside it.*

---

## What Is Built Today

| Component | File | Status |
|---|---|---|
| LAN peer discovery | `src/components/ProfileBrowser` (p2p workspace) | Works on LAN only |
| Fetch peer profiles | `invoke('fetch_profiles_from_peer')` | LAN, read-only |
| Import optimization | `invoke('import_optimization_profile')` | Imports pipeline presets only |
| Rust handlers | `src-tauri/src/commands/p2p_knowledge.rs` | LAN scope only |
| Nav entry | CREATE → P2P Collaborate | Renamed, in place |
| Manual chapter | `id: 'p2p-collaborate'` | Stub, ready for content |

Everything above gets replaced or extended — nothing needs to be deleted, just built on top of.

---

## Architecture — Foundation from Trier Fantasy Football

This app already contains a complete, production-tested P2P stack at:  
**https://github.com/DougTrier/Trier_Fantasy_Football**

We are porting and improving that architecture — not starting from scratch.

### What Fantasy Football Built (reuse directly)

| Component | Technology | File |
|---|---|---|
| LAN discovery | Rust mDNS → Tauri event `PEER_DISCOVERED` | `DiscoveryService.ts` + Rust `start_p2p_services` |
| Internet signaling | Trystero DHT over Nostr relays (decentralized) | `DHTService.ts` |
| Relay fallback | Node.js WebSocket relay (Railway) | `relay-server/server.js` |
| WebRTC transport | `simple-peer` DataChannels | `P2PService.ts` |
| Mutual auth | 3-message ECDSA P-256 handshake | Handshake protocol |
| Session encryption | ECDH ephemeral keys → AES-GCM-256 | Per-connection |
| Invite codes | Base64 `{id, ip, port, ts, ttl}`, 10-min TTL | `generateInvite()` |
| State sync | Event log, `SYNC_REQ { fromSeq }` → LWW | `SyncService` |

### Why This Is Industry-First

Every existing AI collaboration tool runs through company servers:
- VS Code Live Share → Microsoft servers, Microsoft account required
- Replit Multiplayer → Replit servers
- Tuple / CodeTogether → company infrastructure

**More AI P2P uses Trystero over Nostr for signaling.** Nostr is a decentralized, censorship-resistant protocol with no single owner. Once WebRTC connects, all data is direct peer-to-peer and AES-GCM-256 encrypted. No company in the middle. No account required. No Trier OS servers required.

The result: **the first AI collaboration platform that is genuinely serverless and account-free.** Two people, two apps, direct encrypted connection.

### Three Discovery Paths (inherited from Fantasy Football)

**Path 1 — LAN (zero servers)**  
Rust mDNS broadcasts presence on the local network. Peers connect via direct HTTP signaling to private IPs. Completely offline-capable.

**Path 2 — Trystero DHT via Nostr (no company servers)**  
Each app joins a Nostr-backed DHT room keyed to a stable peer UUID. Friends join each other's rooms; Trystero auto-negotiates WebRTC. The Nostr network is decentralized — nobody owns it.

**Path 3 — Relay fallback (for symmetric NAT)**  
A lightweight WebSocket relay brokers the WebRTC handshake only. The relay never sees data — only ICE candidates. Game (or in our case: workspace) data is always direct.

**Path 4 — Invite codes (manual / out-of-band)**  
6-char alphanumeric code, 10-min TTL, encodes enough info for direct connection attempt.

### NAT Traversal
WebRTC ICE with Google public STUN servers covers ~80% of home networks. Symmetric NAT (corporate/strict networks) falls back to relay. User can optionally configure their own TURN server.

### Security Model (inherited)
- ECDSA P-256 long-term identity keys — generated on first launch, stored securely
- 3-message mutual auth handshake before any workspace data flows
- Ephemeral ECDH keys bound into auth signatures (prevents MITM key substitution)
- AES-GCM-256 session encryption on all messages
- Re-handshake attempts on verified connections are rejected

---

---

## Improvements Over Fantasy Football

All six improvements are confirmed in scope.

### 1. Native Rust WebRTC (replace `simple-peer`)
Fantasy Football runs WebRTC in a JavaScript context. More AI uses `webrtc-rs` — native Rust, no JS overhead, better throughput for streaming agent output, file diffs, and swarm state. Runs directly in the Tauri backend.

### 2. OS Keychain for Identity Keys
Fantasy Football stores ECDSA identity keys in localStorage (AES-wrapped). In Tauri we use Windows Credential Manager / macOS Keychain via `tauri-plugin-stronghold` or direct OS keychain calls. Keys never touch disk unprotected.

### 3. CRDT for Collaborative Text (IDE Sync)
Fantasy Football uses Last-Write-Wins event sourcing — correct for roster moves, wrong for simultaneous typing. More AI uses `automerge-rs` (the same CRDT that Figma and Linear use) for the shared IDE. Chat and swarm state stay as event log — only the code editor needs CRDT.

### 4. Multi-Party Sessions (up to 5-6 peers)
Fantasy Football was primarily 2-party. More AI supports full mesh — each peer connects directly to every other peer. With 3 people: A↔B, A↔C, B↔C. Each connection is independently authenticated and encrypted. Practical limit is ~5-6 before mesh overhead becomes noticeable.

### 5. Dual DHT Network — Trystero/Nostr + More AI Native DHT

Two independent DHT signaling paths, both available simultaneously:

**Path A — Trystero/Nostr (always on)**
The inherited Trystero DHT over decentralized Nostr relays. No company servers. Works out of the box.

**Path B — More AI Native DHT (opt-in toggle)**
Running More AI instances form their own BitTorrent-style DHT. Your app online → you become a voluntary signaling node for other More AI users. The more installs, the more resilient the network. Entirely self-contained — no Nostr, no relay, no external infrastructure of any kind.

> **Toggle:** Settings → P2P → "Contribute to More AI Network" (OFF by default)  
> When OFF: only Trystero/Nostr + LAN + relay fallback  
> When ON: app also participates as a DHT node for others  
> The session itself is always private and encrypted regardless of which path signals it — DHT nodes route the handshake only, never see session data

**Why both:** Trystero/Nostr is immediately available with zero setup. The native DHT grows stronger over time as install base grows. Together they create a resilient, fully decentralized discovery layer.

### 6. Persistent Trusted Peers (Friend List)
After a successful verified session, the peer's ECDSA public key is stored as a trusted contact (in OS keychain). Next session: one click to reconnect — no code entry, cryptographically verified identity. The friend list is local only, never synced to any server.

---

## Connection Paths — Full Picture

| Path | Infrastructure | Range | Use case |
|---|---|---|---|
| **LAN / mDNS** | Zero — Rust mDNS | Same network | Home/office, fastest |
| **Trystero / Nostr DHT** | Decentralized Nostr network | Global | Default internet path |
| **More AI Native DHT** | Other More AI installs (opt-in) | Global | Grows with user base |
| **Relay fallback** | Lightweight WebSocket relay | Global | Symmetric NAT fallback only |
| **Invite code** | None — direct | Global | Manual / out-of-band |
| **LoRa radio** | USB LoRa adapter (optional hardware) | 0–15km | Auth + text, offline, off-grid |

---

## LoRa Radio Path (Optional Hardware Feature)

**LoRa** (Long Range radio, pronounced "Laura") is a low-power radio protocol operating at 915 MHz (US) / 868 MHz (EU). It is NOT standard WiFi — it requires a dedicated radio adapter (small USB devices exist, ~$20–40). Range: up to 15km open air, 1–3km urban. Bandwidth: very low (0.3–50 kbps) — text and small payloads only.

### What LoRa enables for More AI P2P

**Authentication anchor (the novel use):**  
Two people in the same room (or within LoRa range) exchange ECDSA public keys over LoRa radio instead of internet. This creates a "physically present" trust — cryptographically stronger than any internet-based key exchange because it cannot be intercepted remotely. After the LoRa auth handshake, subsequent internet sessions use that established trust automatically.

**Offline text messaging:**  
Short text messages between peers when internet is down. Disaster resilience, off-grid use. Think: two team members on a job site with no cell coverage, still able to send AI-assisted messages and coordinate.

**Key verification / QR alternative:**  
Instead of comparing key fingerprints on screen, broadcast your public key over LoRa. Only devices physically nearby receive it. This is novel — no app does this.

### Hardware detection
More AI detects LoRa USB adapters on startup (common chipsets: SX1276, SX1262, LILYGO LoRa32 USB). If detected: LoRa path appears in the connection UI. If not: feature is invisible. No friction for users without the hardware.

### LoRa is additive — never required
Every other path works without LoRa hardware. LoRa is an optional enhancement for users who want maximum security, off-grid capability, or physical-presence authentication.

### Precedent
Meshtastic uses LoRa for off-grid encrypted mesh messaging. No AI collaboration platform has integrated LoRa. This would be a genuine first.

---

## Open Questions (remaining)

2. ~~**Session ownership**~~ — **ANSWERED:** Inviter = host. Simple rule. Both users have full application capabilities. Host sets the IDE folder scope at session start — guest can only see/edit within that folder, cannot browse the host's filesystem outside it.
3. ~~**File sync scope**~~ — **ANSWERED:** Sandbox model. More AI creates an isolated sandbox directory per session (`~/.more_ai/p2p_workspaces/{session_id}/`). Host explicitly copies files in via "Add to workspace." Guest sees only the sandbox — never the host's real filesystem. Sandbox → local project syncs in real time (watch mode, every save). Local → sandbox is manual only (explicit copy-in). CRDT handles simultaneous edits within the sandbox. Session end: host reviews diff, sandbox is archived or wiped.
4. ~~**Resource pooling consent**~~ — **ANSWERED:** Per-session consent dialog on the guest's machine. When the host assigns a swarm lane to a peer model, the peer's app shows "Doug wants to use your [model] — Allow / Deny." Must be approved each session — no persistent auto-share.
5. ~~**Feature priority order**~~ — **ANSWERED:** Phase 1 → 2 → 3 → 4 → 5 confirmed (see Proposed Phases below).
6. ~~**Voice/video**~~ — **ANSWERED:** No video — cursor presence replaces it (see Phase 1). Push-to-talk audio (hold hotkey) + toggle to always-on audio, both via WebRTC audio track. YouTube Live streaming as Phase 6 (ffmpeg RTMP, user supplies stream key, no OBS required).

---

## Technical Stack (confirmed)

| Layer | Technology |
|---|---|
| WebRTC transport | `webrtc-rs` (native Rust) |
| LAN discovery | Rust mDNS (ported from Fantasy Football) |
| DHT signaling — Path A | Trystero over Nostr (ported from Fantasy Football) |
| DHT signaling — Path B | More AI native DHT (new, opt-in toggle) |
| Authentication | ECDSA P-256, 3-message mutual handshake (ported from Fantasy Football) |
| Session encryption | ECDH ephemeral + AES-GCM-256 (ported from Fantasy Football) |
| Key storage | OS keychain via Tauri stronghold (upgrade from localStorage) |
| Text sync (chat/docs) | Event log, LWW (ported from Fantasy Football) |
| Code sync (IDE) | `automerge-rs` CRDT (new) |
| LoRa radio (optional) | Rust serial/USB driver for SX1276/SX1262 chipsets |
| Friend list | Local OS keychain, never synced |

---

*Last updated: 2026-05-19*  
*Status: All open questions answered — ready to write Phase 1 spec*

---

## Open Questions (need answers before spec is written)

1. **Relay server hosting** — Do you have a VPS you can use, or do we need to factor in hosting setup? The relay itself is tiny (~20MB Node.js or Rust process, handles only handshakes and session routing).

2. **Session ownership** — When two people connect, is one the "host" and one the "guest"? Or fully symmetric (either can invite, either can disconnect, no hierarchy)?

3. **File sync scope** — For the shared IDE: does it sync the entire project folder, or just the currently open file? How are conflicts handled if both type at the same time (last-write-wins, or operational transform like Google Docs)?

4. **Resource pooling consent** — When a peer joins, do they automatically share their GPU, or does a dialog appear asking "Allow [friend] to use your models?" with granular controls (yes/no per model)?

5. **Security model** — Invite codes are one-time use or persistent? Is there a friends list / trusted peers list, or always code-based? Should sessions be end-to-end encrypted?

6. **Voice/video** — Is live voice (like a Teams call alongside the shared workspace) in scope, or out of scope for now?

7. **Feature priority order** — Which shared feature ships first? Suggested order:
   - Phase 1: Shared Chat (simplest, proves the connection layer)
   - Phase 2: Shared Swarm (adds resource pooling value)
   - Phase 3: Shared IDE (most complex, requires file sync)
   - Phase 4: Shared Documents (SOPs, playbooks)

---

## Proposed Phases

### Phase 1 — Connection Layer + Shared Chat
*Prove that two machines can connect and communicate.*

- "Start Session" button → generates invite code displayed in app
- "Join Session" input → enter friend's code, establish connection
- Connection status indicator (connected / latency / peer name)
- Presence: see when peer is online, typing indicator in Human Chat

**Cursor presence (replaces video):**
- Each peer's mouse pointer visible everywhere in the app — IDE, chat, swarm, docs
- Pointer labeled with abbreviated name (e.g., "DT" for Doug Trier), distinct color per peer
- Lightweight — position events throttled over the DataChannel, near-zero bandwidth
- You always know exactly where your collaborator is looking without a video feed

**Audio:**
- Push-to-talk: hold a hotkey or on-screen button to transmit voice to peer(s)
- Toggle mode: always-on audio (open mic) for hands-free collaboration
- Runs as a WebRTC audio track on the existing connection — no separate infrastructure
- Both modes available; user picks per session

**Dual-channel chat UI (mirrors existing swarm box layout):**
- **Human Chat box** — always leftmost, always slot 1. Private human-to-human channel. Neither user's AI agents read this context. No agent actions can be triggered from it.
- **Agent Chat boxes** — one box per machine's agent(s), to the right of Human Chat. Agent prompts, agent responses, and agent actions live here only.
- **Two separate prompt inputs** at the bottom: one routes to Human Chat, one routes to Agent Chat. Visually distinct — no ambiguity about which channel you're writing to.
- Human messages are never injected into any agent context window.

**Why this matters:** Humans can talk freely ("what do you think of this approach?") without accidentally triggering agent actions. The human channel is a private sidebar — like a Teams chat running alongside the shared workspace.

**Deliverable:** Two friends can open the app, enter a code, chat privately in Human Chat, and prompt each other's AI agents separately in Agent Chat — with zero risk of casual conversation triggering agent actions.

### Phase 2 — Shared Swarm + Resource Pooling
*Both machines contribute agents to the same swarm run.*

- Peer's available models appear in your swarm lane selector (labeled with peer name)
- Swarm runs can assign lanes to local OR peer models
- Inference requests route to peer's Ollama instance with result returned locally
- VRAM awareness: only offer peer models if their machine reports available headroom
- Consent dialog on peer's side: "Doug wants to use your [model] — Allow / Deny" — required each session, no persistent auto-share

**Deliverable:** A swarm run using 10 local lanes + 10 peer lanes on a combined task.

### Phase 3 — Shared IDE
*Both people coding in the same workspace.*

- **Sandbox model:** More AI creates an isolated directory per session (`~/.more_ai/p2p_workspaces/{session_id}/`)
- Host uses "Add to workspace" to explicitly copy files/folders into the sandbox
- Guest sees only the sandbox file tree — zero access to host's real filesystem
- **Real-time sync:** every sandbox save automatically mirrors back to the host's local project folder (watch mode)
- Local → sandbox is manual only (copy-in), preventing external-edit conflicts during a session
- Peer cursor visible in editor (colored differently, labeled with name)
- Simultaneous edits handled by `automerge-rs` CRDT — no one gets blocked or overwritten
- AI code suggestions from either machine's models appear inline
- Session end: host reviews diff of all changes, sandbox archived or wiped

**Deliverable:** Two people pair-programming in the More AI IDE with shared AI assistance.

### Phase 4 — Shared Documents
*Collaborate on SOPs, playbooks, research.*

- Shared document editor (SOP generator output, playbook YAML)
- Both users can edit; AI from either machine assists
- Export to HTML/PDF works from either side
- Version history per session

**Deliverable:** Two people co-authoring a runbook or SOP with AI assistance from both machines.

### Phase 5 — Async Collaboration + AI-Assisted Branch Merge
*Work separately during the week, merge intelligently.*

**Guest sync-to-local:**
- Before leaving a session, guest can sync the full sandbox to their local machine
- Both users now have their own local copy of the shared project

**Async work:**
- Each person works independently on their copy (no connection needed)
- The last shared session state is saved as a snapshot — the common ancestor

**AI-assisted merge session:**
- Either person initiates a "Sync Session" when ready to merge
- App presents three-panel view: **My Branch** / **Their Branch** / **Our Branch**
- User selects which AI agent (any installed or API model) handles the merge review
- Agent diffs both copies against the common ancestor snapshot (three-way diff)
- Conflicts surfaced as readable suggestions, not raw merge syntax
- User accepts/rejects each suggestion; "Our Branch" is the approved result
- Merged result syncs back to both machines

**Why this matters:** No command line, no `<<<<<<< HEAD`, no Git knowledge required. Two people can collaborate like a professional team using only the More AI interface.

**Deliverable:** Two people who worked separately for a week merge their changes with one AI-guided session and zero merge conflicts left unresolved.

### Phase 6 — Multi-Platform Live Broadcast
*Turn any P2P session into a simultaneous live stream across every major platform.*

**Platform support (all use RTMP/RTMPS — same engine, different endpoints):**

| Platform | Endpoint | Notes |
|---|---|---|
| YouTube | `rtmp://a.rtmp.youtube.com/live2/{key}` | Desktop: no subscriber minimum |
| Twitch | `rtmp://live.twitch.tv/app/{key}` | Largest coding stream community |
| Facebook | `rtmps://live-api-s.facebook.com:443/rtmp/{key}` | RTMPS/TLS |
| X (Twitter) | Twitter Media Studio RTMP | API-gated |
| TikTok | `rtmp://push.tiktok.com/live/{key}` | Requires TikTok LIVE access |
| Kick | `rtmp://ingest.kick.com/live/{key}` | Growing dev/gaming platform |
| Custom RTMP | Any URL + key | Future-proofs any new platform |

**How it works:**
- Settings → P2P → Streaming: user adds stream key per platform — each stored encrypted in `keys.db` (same pattern as all API keys)
- Platforms with no key configured are invisible — the picker only shows what the user has set up
- **"Go Live" button lives in the main app toolbar** — always visible, always accessible. Streaming is independent of P2P session state.
- Works in **solo mode** (no peer connected) and **collaborative mode** (peer connected) with no configuration change
- "Go Live" opens a platform picker — checkboxes for every configured platform
- App **simulcasts** to all selected platforms in parallel — same encoded stream, multiple RTMP destinations
- Rust `rml_rtmp` crate handles the push — no ffmpeg dependency, no OBS required, fully self-contained
- **App-window-only capture**: uses Windows Graphics Capture API (DXGI) to capture only the More AI window HWND — not the desktop, not other apps, never the full screen. Viewers see exactly the workspace, nothing else.
- "LIVE" indicator visible in main toolbar (and in session toolbar for both peers if a P2P session is active)
- Custom RTMP option covers any platform not listed — paste any RTMP URL + stream key

**Audio pipeline:**
- `cpal` crate (WASAPI on Windows) captures audio input — supports any device the OS sees: built-in mic, USB mic, Bluetooth headset, virtual audio devices. All treated identically.
- Settings → P2P → Streaming → Audio Input: device picker populated from `cpal` enumeration. Defaults to Windows system default.
- Stream audio mix: **solo mode** = your mic only. **Collaborative mode** = your mic + peer's incoming WebRTC audio. App detects P2P session state automatically — no manual switching required.
- **Mute button** in session toolbar: software mute — replaces your mic frames with silence in the RTMP stream. Does NOT mute your peer-to-peer WebRTC audio (separate path).
- Optional **Mute Peer from Stream** toggle — stream solo audio even while in a P2P session.
- Visual state: mic icon turns red + "MUTED" label so your status is always clear.
- Mute/unmute lets you have a private side conversation with your peer (P2P audio still live) before returning to the public broadcast.

**Live viewer chat:** Out of scope — managed by the streamer in a separate browser. Each platform's chat API requires separate OAuth credentials on top of the stream key, and mixing viewer chat into the workspace would compete with the Human Chat collaboration channel. The established streamer workflow (second monitor / browser tab for chat) is already familiar. Phase 6B could add a unified chat aggregator if there is user demand after Phase 6 ships.

**Why this matters:** Twitch's coding stream community converts to downloads faster than any other platform. YouTube reaches the broadest audience. Facebook/TikTok/X cover the non-technical crowd who might never find the app otherwise. One button broadcasts to all of them simultaneously — every P2P session becomes a discovery event at scale, with zero marketing spend.

**Deliverable:** Any P2P session can be broadcast live to every configured platform simultaneously with a single button click — making every collaboration a potential public showcase of the platform.

### Phase 6B — Session Recording + AI-Assisted Video Editor
*Record now, polish and publish later.*

**Recording:**
- "Record" button in main app toolbar — available solo or during P2P session (independent of live streaming)
- Can record AND stream simultaneously
- Captures app window only (Windows Graphics Capture API) + audio (solo mic or collaborative mix)
- Saved as MP4 to `~/Videos/More AI Sessions/` or user-configured folder

**Editing surface — four-track timeline:**
- **Video track** — drag handles to trim/cut clips. Greyed segments = removed. AI pre-marks dead air and highlights.
- **Voice track** — waveform visualization, volume slider, mute, fade in/out handles
- **Music track** — generated from More AI Music Center inline. Volume defaults below voice. Fade in/out. Length auto-matches video.
- **Text track** — title cards, lower thirds, auto-captions, chapter markers. Click timeline to place, set duration and screen position.

**Music Center integration (instrumental only):**
- "Generate Music" button inside the editor opens a compact instrumental generator panel — not the full Music Center
- No lyrics, no vocal style, no song structure prompt — just mood, genre, and tempo
- Moods: Ambient, Lo-fi, Upbeat, Cinematic, Focus (and more)
- Duration auto-matches the video length
- ACE Step generates a royalty-free **instrumental music bed** — no vocals, no lyrics
- Since the user generated it themselves it is inherently royalty-free — no licensing issues, no YouTube ContentID strikes
- Track imports directly into the Music timeline track — no file import/export needed
- Full Music Center (with lyrics and vocal generation) remains separate and unchanged

**Text overlay types (all via ffmpeg `drawtext` filter):**
- Full-screen title card (opening/closing)
- Lower third (name + role label)
- Caption bar — auto-populated from Whisper transcript with synced timestamps (one-click)
- Chapter markers — visible as YouTube chapters on upload

**AI assistance layer:**
- Whisper transcribes audio → timestamped transcript
- AI model (user's choice) analyzes transcript → suggests cut points, highlights, chapter titles
- Pre-marks timeline: ✂ cuts, ★ highlights, 📝 caption placements
- User approves or overrides each suggestion in the timeline
- AI writes title, description, and tags for the upload

**Export options:**
- Full edited MP4 — manual upload or direct upload via YouTube OAuth
- Highlight clip — 60–90s AI-selected best moment, pre-formatted (optional vertical crop for TikTok/Reels)
- Audio-only MP3 — podcast version of the session
- Auto-generated YouTube description with chapter timestamps

**Deliverable:** A More AI session — solo or collaborative — goes from raw recording to a polished, published video with custom AI-generated music, synced captions, and a highlight clip, entirely without leaving the app.

---

## Technical Stack (proposed)

| Layer | Technology | Notes |
|---|---|---|
| Relay server | Rust (axum) or Node.js | Tiny — handles session codes + message forwarding only. Stateless beyond active sessions. |
| Transport | WebSocket (via relay) → upgrade to WebRTC DataChannel when direct path available | Relay as fallback, direct as fast path |
| Serialization | JSON for control messages, binary (MessagePack) for file sync and screenshots | |
| Encryption | TLS on relay connection; E2E for session data via ECDH key exchange | |
| Tauri side | `tauri-plugin-websocket` or native Rust WebSocket client | Already available |
| State sync | CRDT (for text) / event log (for swarm/chat) | |
| Auth | Invite codes (6-char alphanumeric, one-time use, 10-min expiry) + optional persistent friend tokens | |

---

## What Does NOT Change

- All existing local functionality works identically whether or not a peer is connected
- No cloud storage of user data — relay only routes messages, never stores them
- Peer connection is opt-in every session — no background persistent connections
- Existing LAN preset sharing (`p2p_knowledge.rs`) can stay as a separate utility

---

*Last updated: 2026-05-19*  
*Status: Planning — open questions above need answers before Phase 1 spec is written*
