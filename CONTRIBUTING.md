# Contributing to More AI by Trier OS

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

More AI by Trier OS is a local-first AI orchestration platform built on Tauri 2 (Rust) and React 19. The codebase spans 30 workspaces, a live governance engine, media generation pipelines, a multi-game AI Colosseum, and a self-evolving IDE module system. If you are here to contribute, you probably already understand what that surface area means. We appreciate your time.

---

## Before You Start

Open a **Discussion** before writing code for anything non-trivial. Issues are for confirmed bugs and accepted feature requests. Discussions are for ideas, architectural proposals, and "I want to help — where?" conversations.

If you are fixing a confirmed bug, comment on the Issue first so we can confirm the fix direction before you invest the time.

---

## Code Standards

### File Headers

Every `.tsx`, `.ts`, `.rs`, and `.css` file you create or meaningfully modify needs a header that gives a developer full situational awareness. A developer landing in a file cold should understand what it does, where it fits, and what it depends on — without reading the full file.

**React component:**
```tsx
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * IdeWorkspace.tsx — IDE Mode Workspace
 * ======================================
 * Full-featured coding environment. Monaco editor, file tree, terminal,
 * Directive Inbox for non-interrupting agent messages, Boot ISO launcher,
 * and a live module system where agents install panels without an app rebuild.
 *
 * -- TAURI COMMANDS --
 *   list_directory       — read workspace file tree
 *   read_file_content    — load a file into the editor
 *   write_file_content   — save editor content to disk
 *   run_terminal_command — execute a shell command in the terminal
 *
 * -- KEY STATE --
 *   workspacePath  — root folder open in the IDE
 *   activeFile     — the file currently open in the editor
 *   isDirty        — unsaved changes pending
 */
```

**Rust module:**
```rust
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! key_store.rs — API Key Storage
//!
//! Cross-platform encrypted key storage. Resolution order:
//!   1. Windows — AES-256-GCM SQLite (vault bypassed by design)
//!   2. macOS   — Keychain Services → AES-256-GCM SQLite
//!   3. Linux   — Secret Service → AES-256-GCM SQLite
//!
//! Keys are NEVER returned to the React frontend. The Rust layer resolves
//! a key, uses it in a single HTTP request, then drops it immediately.
```

Headers that omit copyright, context, or dependency documentation will be flagged in review.

---

## Architecture Rules

**All AI and data logic lives in Rust.** The React frontend never makes direct HTTP calls to AI providers. It calls Tauri commands via `invoke()`. New AI integrations go in `src-tauri/src/adapters/`.

**API keys never touch the frontend.** Keys are stored encrypted in `keys.db`, resolved in Rust, used for a single request, and dropped. A key must never appear in a Tauri event payload, React state, `console.log`, or any log file. See SEC-1 through SEC-19 in [SECURITY.md](SECURITY.md).

**SQLite migrations are immutable.** Once a `.sql` migration file in `src-tauri/migrations/` is applied, it cannot be edited — not even to fix a typo or add a comment. The SQLx checksum will fail on startup and the app will refuse to launch. To change the schema, add a new numbered migration file.

**Every new Tauri command must be registered in `lib.rs`.** Add it to the `.invoke_handler()` call in `src-tauri/src/lib.rs`. If you add a command but don't register it, the frontend `invoke()` call will fail silently.

**Workspace context is reported to the Central Brain.** Every workspace component calls `reportTabContext(tabId, summary)` from `useBrain()`. If you add a new workspace, add this call so agents have situational awareness.

**`buildUIAwarenessBlock` in `uiMap.ts` is the static navigation map.** When you add or change controls in a workspace, update the corresponding entry in `src/lib/uiMap.ts` so voice commands and agents know what's available.

**Zero Rust warnings.** Run `cargo fix` then handle any remaining warnings manually before submitting a PR. Warnings become errors in CI.

---

## Build and Test Requirements

Before opening a PR:

1. `npx tsc --noEmit` — zero TypeScript errors
2. `npm run build` — full Vite build, zero warnings
3. `npx playwright test` — all 194 tests must pass
4. Manual test of any changed UI against a running `npm run tauri dev` build
5. No new `console.error` or `console.warn` unless genuinely exceptional
6. No Rust warnings — `cargo clippy` clean

---

## Pull Request Process

1. Fork the repository and create a descriptively named branch: `fix/chess-agent-timeout` or `feat/whisper-stt`
2. Follow the code standards above
3. Fill out the PR template completely — what changed, what you tested, what you didn't test
4. Submit to `main`

PRs are reviewed manually. You will get direct, specific feedback. We will work with you to get it merged.

---

## What We're Looking For

- **Bug fixes** with clear reproduction steps and a test that catches the regression
- **Performance improvements** with measurable before/after (latency, token count, memory)
- **New AI provider adapters** that follow the existing pattern in `src-tauri/src/adapters/`
- **New workspace panels** that use the IDE live-load module system rather than requiring a rebuild
- **Security improvements** — especially anything in the API key path, bridge agent transport, or CSP
- **Better ideas** — if you see a smarter architecture for something, open a Discussion

If you have real-world experience with AI orchestration, local model infrastructure, Tauri desktop development, Rust async, or Windows Media Foundation — your input is especially valuable.

---

## What We Don't Accept

- Mock data, fake responses, stub APIs, or simulated behavior in production code paths
- New features that add 3D, game assets, or avatar UI (these sections are permanently removed)
- Changes that introduce Rust warnings or TypeScript errors
- PRs that skip the Playwright suite
- New SQLite columns added to existing migration files

---

*More AI by Trier OS is built and maintained by Doug Trier. All contributions are reviewed before merge.*
