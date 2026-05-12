# More AI Bridge Agent

The More AI Bridge Agent is a secure, lightweight rust-based relay that exposes local Large Language Models (like Ollama or LM Studio) to More AI instances on your LAN or external servers.

It provides zero-trust security by enforcing HTTPS via auto-generated TLS certificates and Bearer Token API Key protection.

## Features
- **OpenAI-Compatible Streaming Endpoint:** Translates traffic automatically.
- **Auto-TLS:** Generates self-signed certificates on the first run and exposes the SHA-256 fingerprint for strict pinning by clients.
- **LAN / GPU Box Support:** Run heavy models on a dedicated local machine and connect securely from your laptop.
- **Privacy-First:** Prompts and responses are NEVER logged or persisted. Only minimal execution metadata is retained.

## 1. Installation

Build the bridge from source using Cargo:

```bash
cd more-ai-bridge
cargo build --release
```

The portable binary will be located at `target/release/more-ai-bridge.exe` (Windows) or `target/release/more-ai-bridge` (Linux/macOS).

## 2. Configuration

Create the bridge configuration file at `~/.more_ai/bridge/bridge_config.json`:

```json
{
  "enabled": true,
  "host": "0.0.0.0",
  "port": 8443,
  "api_key": "sk-your-secure-bridge-key",
  "upstream_url": "http://127.0.0.1:11434/v1/chat/completions",
  "allowed_models": ["llama3", "mistral"],
  "shareable": false,
  "cost_tier": "free",
  "limits": {
    "requests_per_minute": 10,
    "max_tokens_per_request": 8192,
    "daily_tokens_cap": 100000
  }
}
```

### Config Options
- **enabled**: Kill switch. Set to `false` to instantly block all traffic without stopping the process.
- **host**: Set to `0.0.0.0` to listen on all interfaces (LAN sharing), or `127.0.0.1` for local-only.
- **port**: The port the HTTPS server will bind to.
- **api_key**: The Bearer token required by clients to execute prompts. **Do not leave empty.**
- **upstream_url**: The URL of your local LLM (e.g., Ollama: `http://127.0.0.1:11434/v1/chat/completions`).
- **allowed_models**: Array of exact model names permitted. Attempts to call other models are rejected.
- **shareable**: Controls P2P Friend Share behavior. If `cost_tier` is `"paid"` and `shareable` is `false`, external network requests are strictly forbidden.
- **cost_tier**: Informational tier label (`"free"` or `"paid"`).
- **limits**: Hard usage caps per IP to prevent spam and protect your AI resources.

## 3. Running the Bridge

Execute the binary:

```bash
./more-ai-bridge
```

On the **first run**, it will generate a secure `cert.pem` and `key.pem` in `~/.more_ai/bridge/`. 
**Crucial:** Look at the console output for the `Certificate SHA-256 Fingerprint`.

```
INFO  Generating new self-signed certificate...
INFO  Certificate generated and saved to ~/.more_ai/bridge/cert.pem
INFO  Certificate SHA-256 Fingerprint: d7a8fbb...
INFO  Starting HTTPS server on 0.0.0.0:8443
```

## 4. Connecting from More AI

1. Open More AI.
2. Go to Settings -> AI Providers -> **Add Model**.
3. Fill in the details:
   - **Provider Type:** Bridge Node
   - **Endpoint URL:** `https://<BRIDGE_IP>:8443`
   - **API Key:** The key from your `bridge_config.json`.
   - **Model Name:** One of the names in your `allowed_models` array.
4. Click **Test Connection**. 
5. During the initial connection, More AI securely calculates the certificate fingerprint and **pins** it to the DB (Trust On First Use).

### Certificate Pinning & Security
Because the Bridge operates securely via HTTPS on local networks (without public Certificate Authorities), More AI utilizes **Certificate Pinning**. 

If the underlying IP, Bridge Server, or network is intercepted (MitM), the certificate fingerprint will mismatch. The More AI engine will instantly block the prompt execution with a security warning.

### API Key Rotation
If you need to rotate your key:
1. Stop the Bridge.
2. Update `api_key` in `~/.more_ai/bridge/bridge_config.json`.
3. Start the Bridge.
4. Update the key in the More AI App.

### Running on a Cloud GPU Box
You can run the Bridge on a rented cloud GPU:
1. Ensure the `bridge_config.json` `host` is `0.0.0.0`.
2. Ensure firewall rules allow inbound traffic on your chosen `port`.
3. **DO NOT EXPOSE UNENCRYPTED LLM PORTS (like 11434).** Only expose the Bridge port (e.g., 8443) to the public internet. The Bridge acts as the authenticated TLS guard.

### Build & Release
To create reproducible release artifacts with SHA-256 checksums:

**Windows:**
\\\powershell
.\build_release.ps1
\\\`n
**Linux / macOS:**
\\\ash
./build_release.sh
\\\`n
These scripts compile the binary via cargo build --release and place the executable and its checksum in the elease/ folder.

### Daemon / Service Mode
More AI Bridge includes scripts to run securely as a background service on Windows, macOS, and Linux.
Navigate to the service-scripts directory and use the OS-specific installer.

**Windows (Admin PowerShell):**
\\\powershell
.\service-scripts\windows\install-service.ps1
\\\`n
**Linux / macOS (Root/sudo):**
\\\ash
./service-scripts/linux/install-service.sh
\\\`n
**Commands provided for each OS:**
- install-service (Requires Admin/Root)
- uninstall-service (Requires Admin/Root)
- start-service 
- stop-service 
- status-service 

*Note: The service defaults to binding to 127.0.0.1. You must manually update ridge_config.json to .0.0.0 and restart the service if you wish to accept external connections.*
