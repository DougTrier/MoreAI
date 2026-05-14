# Installation Guide — More AI by Trier OS

---

## Desktop Application

### Windows

**Option A — Installer (recommended)**
Download the latest `.msi` or `.exe` installer from the [GitHub Releases](https://github.com/DougTrier/more-ai-trier-os/releases) page.
Run the installer — no administrator rights required, installs to your user profile.

**Option B — Build from source**
```powershell
# Prerequisites: Node.js 18+, Rust stable, WebView2 runtime (ships with Windows 11)
git clone https://github.com/DougTrier/more-ai-trier-os.git
cd "more-ai-trier-os"
npm install
npm run tauri build
# Installer output: src-tauri/target/release/bundle/
```

### macOS
```bash
# Prerequisites: Node.js 18+, Rust stable, Xcode Command Line Tools
npm install
npm run tauri build
# Output: src-tauri/target/release/bundle/macos/
```

### Linux
```bash
# Prerequisites: Node.js 18+, Rust stable, webkit2gtk, libayatana-appindicator3
npm install
npm run tauri build
# Output: src-tauri/target/release/bundle/deb/ or appimage/
```

### Run in Development Mode
```bash
npm install
npm run tauri dev
```

---

## Bridge Agent Service (Optional)

The Bridge Agent lets you share a local LLM (e.g. Ollama) securely with other More AI instances on your LAN or VPN. It runs as a background service with HTTPS + TLS fingerprint pinning. **NAT traversal and public relay servers are intentionally omitted.**

### Windows Service

1. Build the bridge agent:
   ```powershell
   cd more-ai-bridge
   cargo build --release
   ```
2. Copy `more-ai-bridge.exe` to a permanent location (e.g. `C:\Program Files\Trier OS\Bridge\`).
3. Copy `bridge_config.example.json` to `bridge_config.json` and set your IP, port, and TLS settings.
4. Open an **Administrator** PowerShell in that directory and run:
   ```powershell
   .\scripts\install-service-win.ps1
   ```
5. To stop and uninstall: `.\scripts\uninstall-service-win.ps1`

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

## Database & App Data

More AI stores all user data in the OS app data directory — never in the project folder.

| OS | Path |
|----|------|
| Windows | `%APPDATA%\com.trieross.more-ai\` |
| macOS | `~/Library/Application Support/com.trieross.more-ai/` |
| Linux | `~/.config/com.trieross.more-ai/` |

API keys are encrypted with AES-256-GCM and stored in SQLite. On macOS and Linux the OS credential vault (Keychain / Secret Service) is used as the primary store where available. On Windows, AES-256-GCM SQLite is the sole store. No keys are ever written to plain text files.

---

## Development Prerequisites

| Requirement | Version | Notes |
|-------------|---------|-------|
| Node.js | 18+ | [nodejs.org](https://nodejs.org) |
| Rust | stable | [rustup.rs](https://rustup.rs) |
| WebView2 | any | Ships with Windows 11; download for Windows 10 |
| Xcode CLT | any | macOS only |
| webkit2gtk | 4.1+ | Linux only |

Full Tauri prerequisites: [tauri.app/start/prerequisites](https://tauri.app/start/prerequisites)
