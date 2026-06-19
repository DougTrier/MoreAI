# Resource Provenance

This file records source and checksum information for native binaries that are intentionally tracked because the Windows installer is expected to work without downloading these tools after install.

## FFmpeg

- Path: `src-tauri/resources/ffmpeg.exe`
- Purpose: media recording, voice/music export, and video/media processing helpers
- Version: 7.1.1 essentials build, per `scripts/build-release.ps1`
- Source URL: `https://github.com/GyanD/codexffmpeg/releases/download/7.1.1/ffmpeg-7.1.1-essentials_build.zip`
- Upstream/source project: `https://ffmpeg.org/`
- License: FFmpeg is distributed under LGPL/GPL terms depending on enabled build options; this bundled Gyan essentials build must be treated as GPL-compatible for redistribution review.
- SHA256: `B90225987BDD042CCA09A1EFB5E34E9848F2D1DBF5FBCD388753A44145522997`
- Size observed: 87,429,632 bytes

## BitNet / llama.cpp server

- Path: `src-tauri/resources/bitnet_engine/llama-server.exe`
- Purpose: bundled BitNet/llama.cpp server engine so users do not have to download the engine after install
- Version: `b9165`, per `src-tauri/resources/bitnet_engine/version.json`
- Source URL: latest Windows x64 CPU/AVX2 zip selected from `https://api.github.com/repos/ggerganov/llama.cpp/releases/latest` by `scripts/build-release.ps1`
- Upstream/source project: `https://github.com/ggerganov/llama.cpp`
- License: MIT, per llama.cpp project license
- SHA256: `DA2F24E12F6E043CA02794DD9624220B40BE57DFD08DF29D95059C25334A2BC5`
- Size observed: 12,068,864 bytes

