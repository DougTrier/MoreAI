# Offline Installer Export Specification

Last updated: 2026-06-09

More AI should let a user export one offline installer that includes the app plus the runtimes and models they choose.

## Product Rule

The normal online installer stays small. The offline export can be large, but it must be simple: one installer path for ordinary users.

## Export Contents

An offline installer export must include:

- More AI desktop application.
- Database migrations.
- Embedded Python runtime and approved wheelhouses.
- DugBee polished voice assets and fallback voice engine.
- Ollama runtime when selected.
- llama.cpp / BitNet runtime when selected.
- FFmpeg and media tooling when selected.
- WebView2/bootstrap prerequisite or installer.
- ComfyUI or another image runner when selected.
- Selected local model weights.
- Runtime/model manifest with versions, paths, sizes, licenses, and hashes.

## Export Manifest

Each export writes `offline_manifest.json` with:

```json
{
  "created_at": "2026-06-09T00:00:00Z",
  "more_ai_version": "1.33.0",
  "platform": "windows-x64",
  "runtimes": [],
  "models": [],
  "dependencies": [],
  "total_size_bytes": 0,
  "license_notes": [],
  "integrity": {
    "algorithm": "sha256",
    "files": []
  }
}
```

## UX Requirements

- Show estimated export size before creating the package.
- Warn when a selected model does not fit the target hardware profile.
- Explain that the offline installer includes chosen model weights and may be large.
- Do not split packs by default.
- Advanced pack splitting can be added later, but must not complicate the normal flow.

## Acceptance

- A clean offline machine can install More AI without terminal commands.
- Selected local chat models can answer after install.
- Selected voice assets make DugBee polished voice available at startup.
- Missing optional runtimes show setup guidance instead of stack traces.
