# Installation Guide — More AI by Trier OS

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

---

## Windows — Installer (Recommended)

Download the latest **NSIS EXE installer** from the [GitHub Releases](https://github.com/DougTrier/MoreAI/releases) page.

```
More AI Application_1.33.0_x64-setup.exe
```

Run the installer — no administrator rights required. Installs to your user profile. The installer bundles:

- The application shell (Tauri + React frontend)
- Python 3.11 embeddable runtime (`python_env.zip` — no system Python needed)
- All pip packages for all servers pre-installed (torch CPU, TTS, fastapi, transformers, etc.)
- Music generation runtime (`python_music_env.zip`)
- FFmpeg binary
- llama.cpp / BitNet engine binary (CPU/Vulkan-ready by default; CUDA DLL pack can be added separately)
- Governance pack files

**No internet connection required after install**, except for:
- AI model weights such as Granite 4.1 8B (downloaded on first use — hardware-specific, too large to bundle)
- PyTorch CUDA upgrade (offered during onboarding if an NVIDIA GPU is detected)
- P2P Collaborate peer discovery (requires outbound WebSocket to Nostr relay servers)

> **MSI note:** The official release script currently packages the NSIS EXE only. MSI remains blocked until it has its own validation path.

---

## Windows — Build from Source

Prerequisites: Node.js 18+, Rust stable, WebView2 runtime (ships with Windows 11; download for Windows 10).

```powershell
git clone https://github.com/DougTrier/MoreAI.git
cd MoreAI
npm install

# Always use the release script — NOT npm run tauri build directly.
# The script downloads Python, bootstraps pip, installs all server dependencies,
# and packages python_env.zip before invoking Tauri.
.\scripts\build-release.ps1

# Installer output:
#   src-tauri/target/release/bundle/nsis/  ← use this
```

See [docs/RELEASE_BUILD_PROCESS.md](docs/RELEASE_BUILD_PROCESS.md) for full release build documentation.

---

## Development Mode

```bash
npm install
npm run tauri dev
```

Development mode uses live-reload and points to your locally running AI services. It does not bundle Python or pip packages — those are only needed for the production installer.

---

## macOS / Linux

More AI is currently developed and tested on Windows. The Tauri shell compiles on macOS and Linux, but the Python server bundling and Windows-native screen recording are Windows-only. Cross-platform support is planned.

```bash
# macOS
npm install && npx tauri build
# Output: src-tauri/target/release/bundle/macos/

# Linux (requires webkit2gtk 4.1+, libayatana-appindicator3)
npm install && npx tauri build
# Output: src-tauri/target/release/bundle/deb/ or appimage/
```

---

## Bridge Agent (Optional — LAN / VPN Compute Sharing)

The Bridge Agent exposes a local LLM (e.g. Ollama) as a secure HTTPS endpoint that other More AI instances on your LAN or VPN can use. It is a pure relay — no prompt or response data is written to disk.

### Security properties

| Property | Value |
|---|---|
| Protocol | HTTPS only — no plain HTTP on non-localhost |
| Certificate | Self-signed, fingerprint pinned in both nodes |
| Authentication | Bearer token required on every request |
| Data at rest | None — pure relay |
| NAT traversal | Intentionally unsupported |

### Windows

```powershell
cd more-ai-bridge
cargo build --release
# Copy more-ai-bridge.exe to a permanent location
# Copy bridge_config.example.json → bridge_config.json and configure IP, port, TLS
# In an Administrator PowerShell from that directory:
.\scripts\install-service-win.ps1
# To uninstall:
.\scripts\uninstall-service-win.ps1
```

### Linux (systemd)

```bash
cd more-ai-bridge && cargo build --release
sudo cp target/release/more-ai-bridge /usr/local/bin/
sudo cp bridge_config.example.json /etc/more-ai/bridge_config.json
# Edit /etc/more-ai/bridge_config.json with your settings
sudo ./scripts/install-service-linux.sh
systemctl status more-ai-bridge
```

### macOS (launchd)

```bash
cd more-ai-bridge && cargo build --release
sudo ./scripts/install-service-mac.sh
launchctl list | grep more-ai-bridge
```

---

## App Data Location

More AI stores all user data in the OS app data directory — never in the install or project folder.

| OS | Path |
|----|------|
| Windows | `%APPDATA%\com.trieross.more-ai\` |
| macOS | `~/Library/Application Support/com.trieross.more-ai/` |
| Linux | `~/.config/com.trieross.more-ai/` |

AI model weights are downloaded to `~/.more_ai/` on first use.

### Databases

| File | Purpose |
|---|---|
| `more_ai.db` | Main registry: models, chats, migrations, API catalog, swarm configs |
| `keys.db` | Encrypted API keys — isolated from main DB |
| `model_scores.db` | Inference run logs, quality summaries, audit events, hash-chain checkpoints |
| `provenance.db` | Code block authorship, revision diffs, hash-chain checkpoints |
| `memory.db` | Project memory, conversation context |

API keys are encrypted with AES-256-GCM and stored in `keys.db`. On Windows, AES-256-GCM SQLite is the sole storage mechanism (Windows Credential Manager is not used). On macOS and Linux the OS credential vault is the primary store with AES-256-GCM SQLite as fallback. Keys are never written to plain text files.

---

## Development Prerequisites

| Requirement | Version | Notes |
|-------------|---------|-------|
| Node.js | 18+ | [nodejs.org](https://nodejs.org) |
| Rust | stable | [rustup.rs](https://rustup.rs) |
| WebView2 | any | Ships with Windows 11; [download for Windows 10](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) |
| Xcode CLT | any | macOS only — `xcode-select --install` |
| webkit2gtk | 4.1+ | Linux only |

Full Tauri prerequisites: [tauri.app/start/prerequisites](https://tauri.app/start/prerequisites)
