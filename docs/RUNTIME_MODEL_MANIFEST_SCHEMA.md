# Runtime And Model Manifest Schema

Last updated: 2026-06-09

This document defines the release manifest More AI uses to describe bundled, managed, detected, and downloadable runtimes and models.

## Goals

- Tell the truth about what is installed, detected, runnable, missing, deprecated, or blocked.
- Keep primary selectors clean: show only models usable on that surface right now.
- Keep setup and diagnostics rich: show unavailable assets with the exact repair action.
- Support online setup, first-run Starter Pack setup, and offline installer export from one schema.

## Runtime Manifest

Each runtime entry should include:

```json
{
  "id": "ollama",
  "label": "Ollama Runtime",
  "kind": "chat_runtime",
  "version": "detected-or-bundled-version",
  "install_state": "installed | missing | downloading | installing | repair_needed",
  "run_state": "running | stopped | blocked | unknown",
  "managed_by_more_ai": true,
  "required_for": ["chat", "code", "local_llm"],
  "supported_platforms": ["windows-x64", "macos-arm64", "linux-x64"],
  "download_url": "https://...",
  "license": "runtime license",
  "installed_path": "C:/...",
  "service_url": "http://127.0.0.1:11434",
  "health_url": "http://127.0.0.1:11434/api/tags",
  "last_verified_at": "2026-06-09T00:00:00Z",
  "repair_action": "install | start | update | configure | none"
}
```

## Model Manifest

Each model entry should include:

```json
{
  "id": "llama3.2:3b",
  "label": "Llama 3.2 3B",
  "provider": "Meta",
  "runtime": "ollama",
  "source": "ollama_library | huggingface | openrouter | direct_api | local_folder",
  "source_url": "https://...",
  "license": "model license",
  "capabilities": ["chat", "reasoning", "code"],
  "input_modalities": ["text"],
  "output_modalities": ["text"],
  "download_size_bytes": 2100000000,
  "installed_size_bytes": 2300000000,
  "minimum_ram_mb": 8192,
  "recommended_ram_mb": 12288,
  "minimum_vram_mb": 0,
  "recommended_vram_mb": 0,
  "hardware_fit": "good | acceptable | risky | unsupported",
  "quality_tier": "starter | balanced | advanced | premium",
  "best_for": ["general chat", "private local use"],
  "deprecation_status": "current | deprecated | sunset",
  "replacement_model_id": null,
  "last_verified_at": "2026-06-09T00:00:00Z",
  "pricing_source_url": null,
  "pricing_checked_at": null
}
```

## Selector Rule

Primary selectors must show only entries where:

- The model is enabled.
- The runtime is installed and running, or the provider key is valid.
- The model capability matches the surface.
- The model is not reserved for voice, service, diagnostics, or another incompatible role.
- The model is not deprecated unless the user explicitly enables deprecated models.

Unavailable models belong in setup or diagnostics with a plain repair action.
