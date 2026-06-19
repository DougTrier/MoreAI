# More AI Compilation And Runtime Packaging Expectations

Status: current release expectation and packaging truth

Owner: Doug Trier

Last updated: 2026-06-14

## Product Promise

More AI should be installable by a normal user without making them search the web, run terminal commands, configure PATH, install Python packages, hunt for ports, or manually wire together AI tools. If a feature is visible in the application, More AI should either make that feature usable automatically or clearly guide the user through one approved setup flow.

## What Compile Means For More AI

For this project, "compile the application" means more than producing the Tauri executable. A release build should package or manage every runtime needed for the app experience:

- The Tauri desktop shell, Rust backend, React frontend, static assets, and database migrations.
- The Python sidecar runtime and Python packages required by built-in local services.
- DugBee voice services, voice assets, and a verified fallback path.
- Local model discovery, import, and startup helpers for supported runtimes.
- Required media tooling such as FFmpeg when music, video, voice, or image features depend on it.
- First-run setup checks that repair missing runtime pieces without sending the user to random documentation.

The operational release-build runbook is maintained in [RELEASE_BUILD_PROCESS.md](RELEASE_BUILD_PROCESS.md). Plain `npm run tauri build` is not considered a complete More AI release build unless the release resources are injected by the packaging script.

## User Experience Rule

The user should not need to know what Ollama, ComfyUI, Hugging Face, Piper, FFmpeg, WebView2, CUDA, DirectML, Python, pip, cargo, npm, ports, environment variables, or model manifests are in order to use More AI. Advanced users may inspect and tune these pieces, but ordinary users should get guided buttons and plain-language status.

## Quickest Win: First-Run AI Bootstrap

More AI must never open into an empty AI experience. If the app launches and no usable AI model is available, the app should show visible startup progress and guide the user to a real model path: use existing local models, install a recommended local Starter Pack, use hosted/API models, or skip for now with clear consequences.

The first-run bootstrap flow should be:

- Scan first. More AI checks for existing local models and runtimes before downloading anything.
- Import what already exists. Usable models from Ollama, llama.cpp, Hugging Face, LM Studio, ComfyUI, and More AI model folders should be classified and added to the correct selectors.
- If usable models exist, do not force a starter download. The app should only repair missing runtime links needed to use the models.
- If no usable local AI exists, show the Starter Pack setup after a clear notice.
- Be honest during setup. The app should clearly explain that More AI does not ship large model weights inside the installer because of size, and it should ask before downloading local starter models.
- After bootstrap, direct the user to Settings > Local LLM for larger, higher-quality, or specialized model options.

Suggested first-run message:

> More AI is a multi-agent AI app, but we do not ship large AI models inside the installer. During setup we did not find any usable local models on this computer. You can install a recommended local Starter Pack, use a hosted/API model, import an existing GGUF model, or skip for now. If you install the Starter Pack, More AI will show download progress and keep Cancel and Skip available.

## Starter Pack Requirement

The Starter Pack should provide the minimum local AI baseline:

- Ollama runtime, installed or connected if already present.
- Smallest practical Ollama chat model that can answer basic questions.
- llama.cpp or BitNet runtime for low-resource fallback.
- Smallest practical llama.cpp or BitNet model for CPU-only systems.
- DugBee voice runtime and voice assets if missing.
- Model registry entries wired into Chat, DugBee, and other compatible surfaces.

The default installer should be application-size focused. Large model weights should not be bundled into the main installer. If the first-run scan finds no usable models, More AI should offer the lightest practical starter models only after telling the user what is happening and why.

DugBee polished voice is a core first-launch requirement and should be ready without waiting for the Starter Pack LLM downloads. Voice/TTS assets and local LLM chat models are separate dependency tracks.

The Starter Pack should prefer reliability over quality. It exists so More AI is alive on first launch. Higher-quality models should be optional downloads.

## Hardware-Aware Model Guidance

More AI should detect CPU, RAM, GPU, VRAM, and available disk space before recommending local model downloads.

When a selected model is larger than the detected system is likely to run well, the app should warn the user before download:

> This model is larger than your detected system is likely to run well. It may be very slow, may not fit in memory, or may fail to load. You can still download it if you want to try.

More AI should not block the user from downloading a model solely because the system may struggle. It should warn honestly, explain the reason, and let the user decide.

For onboard graphics, low VRAM, or low RAM systems, More AI should:

- Prefer CPU-safe llama.cpp or BitNet starter models.
- Recommend OpenRouter as a practical hosted option.
- Explain that OpenRouter gives access to many models with one API key and avoids local GPU limits.
- Still allow the user to configure direct provider APIs such as OpenAI, Claude, Gemini, DeepSeek, and others.

Hardware guidance must account for NVIDIA, AMD, Intel, ARM AI chips, and macOS unified memory. More AI should detect the user's hardware and recommend the best supported runtime and model path honestly.

## Curated Model Manifest

More AI should maintain an always-current model manifest so users do not have to hunt for compatible models.

The manifest should include:

- Model name and provider.
- Runtime target: Ollama, llama.cpp, BitNet, Hugging Face, LM Studio, ComfyUI, direct API, or OpenRouter.
- Capability: chat, reasoning, code, vision, image generation, embeddings, audio, music, video, or moderation.
- Download size and estimated installed size.
- RAM, VRAM, GPU, CPU, and disk guidance.
- Quality tier and best-for tags.
- Source URL and license notes when available.
- Last verified date.
- Deprecation status and recommended replacement when a model is outdated.

The app should refresh this manifest from a trusted More AI source and keep a bundled fallback copy for offline installs.

## Normal Online Feature Downloads

For normal online setup, More AI should maintain separate optional download groups by feature area. This matches the way the app already presents model downloads and keeps the experience understandable without making the offline installer complicated.

Online feature download groups should include:

- Local models and discovered Ollama models.
- BitNet and llama.cpp CPU-safe models.
- Chat models.
- Image generation models and image runtime requirements.
- Document creation models.
- Code creation and developer models.
- Video generation models.
- Music generation models.
- Voice and audio models where applicable.

Each group should provide:

- A current curated list.
- A refresh action.
- Plain-language model descriptions.
- Download size and installed size when known.
- Hardware and runtime requirements.
- A one-click download path.
- Automatic registration into the correct More AI selectors after download.
- A clear explanation when a backend such as ComfyUI, Automatic1111, AudioCraft, Ollama, or llama.cpp is required.

## Bundled Or Managed Dependencies

More AI should handle these as bundled, managed, or guided dependencies:

- Ollama runtime: managed external for the current release. More AI can install, start, stop, repair, scan, and import Ollama models, but the EXE/MSI must not claim Ollama is bundled unless a future legal/license/update-size task explicitly approves that change.
- Ollama models: detect installed models, import usable models into More AI, and offer approved downloads from inside the app.
- llama.cpp / BitNet runtime: More AI-owned CPU-safe path when `bitnet_engine\llama-server.exe` is present in release resources or extracted managed runtime.
- ComfyUI or another local image runner: detect running installs, discover the active port by process and health checks, and offer an in-app setup path when missing.
- Hugging Face model cache: scan known cache locations, classify downloaded model types, and make compatible image/chat/audio models usable without duplicate entries.
- LM Studio and other local model apps: detect installed apps and running servers, then expose only usable models.
- Python embedded runtime: include the exact Python runtime and wheel set needed by More AI services.
- Voice stack: include DugBee Local TTS runtime assets and make diagnostics show the actual engine being used.
- WebView2 or browser bridge dependencies: detect missing pieces and launch the official installer or bundled bootstrapper.
- FFmpeg and media tools: include or managed-download known-good binaries when media features require them.

## No Mock Or Fake Release Builds

Mocks, fixtures, and simulated machine profiles are allowed only for tests and audits. Compiled EXE/MSI builds must call the real Tauri commands, use real runtime manifests, use real setup/import/download flows, and must not ship fake model success paths. The packaging contract checks that E2E-only globals and the mock Tauri bridge do not leak into production `src` or `src-tauri\src` code.

## Image Generation And Editor Expectations

The Picture Editor is dual purpose: it must remain useful as a normal image editor even when no image-generation model is available.

When the user asks about image generation, DugBee and COE should clearly explain the available options:

- Use a hosted API image model if the user has a matching provider key.
- Use OpenRouter image models when available through the user's OpenRouter key.
- Detect and use existing local ComfyUI or Hugging Face image models.
- Offer to download and configure ComfyUI and a hardware-appropriate image model when no local image runner is available.
- Recommend the best current image model for the user's system and explain the tradeoff in plain language.

More AI should do the heavy lifting. The user should not have to know how to install ComfyUI, find checkpoints, wire folders, choose ports, or tune default generation settings before creating an image.

## External Application And API Integration

More AI should support application-to-application integration in both directions.

Inbound integration:

- A user can add an external application inside More AI.
- The user can enter the external application's API endpoint, key, authentication type, and allowed actions.
- More AI can pull data from that application, answer questions about it, and use it as a governed tool source.

Outbound integration:

- More AI can generate an API key or integration credential for another application to call More AI.
- The user can plug that More AI key into their own application, such as Trier OS, so that application can ask More AI questions, request actions, or exchange data.
- Permissions, scopes, rate limits, audit logs, and revocation must be built into this integration path.

The goal is a plain-language integration setup where users do not need to hand-code API clients unless they choose to.

## Dependencies That May Need User Approval

Some dependencies are large, license-sensitive, hardware-specific, or tied to third-party accounts. More AI can still guide them, but should ask before installing:

- Large model weights.
- CUDA, ROCm, DirectML, or GPU vendor drivers.
- ComfyUI custom nodes and extensions.
- Paid API providers and user API keys.
- Desktop app bridges for ChatGPT, Claude, Gemini, Copilot, or other third-party apps.
- Optional offline packs for image, video, music, and voice generation.

## Release Acceptance Test

A release candidate should pass this clean-machine test:

- Install More AI on a clean Windows machine.
- Launch the app with no terminal commands.
- DugBee voice becomes ready and diagnostics show the actual engine.
- The app creates required databases automatically.
- The app detects an existing local LLM runtime or offers a managed/guided install path.
- The app scans for existing Ollama, llama.cpp, Hugging Face, LM Studio, ComfyUI, and More AI models.
- Existing usable models are imported into the correct selectors without duplicates.
- If no usable local AI model exists, the app offers the Starter Pack with clear plain-language status and explicit download consent.
- The user can download or import at least one local chat model from inside More AI and use it in Chat.
- The user can detect or install a supported local image runner, or choose a hosted image API if hardware is not suitable.
- Installed local models do not appear twice.
- Unsupported or reserved models are hidden from selectors that cannot use them.
- Missing optional dependencies show one guided setup action, not a stack trace.

## Resolved Decisions From Doug

- Main installer scope: keep the main installer focused on the application and required runtimes, not bundled model weights.
- Ollama: manage the external Ollama runtime for this release; do not describe it as bundled.
- Starter models: if no local models are found, More AI offers an Ollama starter and a llama.cpp or BitNet starter based on detected system specs, but downloads only after the user approves.
- DugBee voice: polished DugBee voice should be available on first launch.
- Image generation: Picture Editor remains useful as an editor by default. Image generation can use API models, OpenRouter, existing local models, or a guided local setup.
- ComfyUI: support both paths. Detect and use existing ComfyUI models, and offer to download and configure ComfyUI and models when missing.
- Hardware support: detect hardware and guide honestly across NVIDIA, AMD, Intel, ARM AI chips, and macOS unified memory.
- Speech freedom mode: do not make this a compilation expectation topic. Current speech behavior is acceptable for this document.
- Third-party desktop apps: bridge all detected compatible apps, not just one preferred vendor.
- Offline installer export: users should be able to export one large, simple installer that includes their chosen runtimes and models. Do not split the offline export into confusing pack choices unless an advanced user explicitly asks for that later.
- Minimum offline experience: with an onboarded local model, users should get the fullest possible offline experience across every surface the model can support.
- API integrations: users should be able to add external applications and API keys to More AI, and More AI should also issue integration keys for external apps such as Trier OS.
- Starter model selection: if the user does not know what to choose, More AI should select a good Ollama starter model and a good llama.cpp or BitNet starter model based on detected system specs. The goal is a happy medium, not the absolute smallest model if that model gives a poor first impression.
- Starter download size target: choose the smallest download that actually works well enough to show More AI's value.
- Starter setup controls: first-run model downloads should show progress plus Skip and Cancel controls. If the user cancels or skips, More AI should clearly explain that a local model or API model will be needed later for the best experience.
- Normal online setup: maintain separate optional feature downloads for chat, image, voice, video, music, document, code, and developer-tool models. This is separate from offline installer export, which remains one large simple installer.

## Proposed Default Direction

The default direction should be:

- Keep the base installer reasonable.
- Include all small required runtimes.
- Provide first-run managed installers for large runtimes.
- Guarantee a first-run AI baseline by importing existing models or installing the Starter Pack.
- Offer curated optional packs for local chat, image generation, voice, video, and music.
- Never show a feature as ready unless More AI can use it.
- Never leave the user to search for setup instructions.
