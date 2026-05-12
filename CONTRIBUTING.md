# Contributing to More AI by Trier OS

More AI by Trier OS is a local-first AI orchestration platform. The codebase spans a Rust backend (Tauri 2), a React 19 frontend, 31 workspaces, a live governance engine, media generation pipelines, and a self-evolving IDE module system. If you're reading this to contribute, you probably already know what that means in terms of surface area. We appreciate you taking the time.

---

## Before You Start

Open a **Discussion** rather than an Issue if you want to explore an idea before coding it. Issues are for confirmed bugs and accepted feature requests. Discussions are for everything else.

If you are fixing a bug, open the Issue first (or comment on the existing one) so we can confirm the fix direction before you invest the time.

---

## 1. The Documentation Standard

Every `.tsx`, `.ts`, `.rs`, and `.css` file you create or meaningfully modify should have a header that gives a developer full situational awareness. We are not enforcing a density ratio — we are enforcing **awareness**. A developer landing in a file cold should understand what it does, where it fits, and what it depends on.

### What a good header contains

1. **Copyright line** — `// Copyright © 2026 Doug Trier / Trier OS. MIT License.`
2. **Module title** — filename plus a human-readable description
3. **Purpose paragraph** — 2–3 sentences: what this does, why it exists, how it fits the architecture
4. **Key dependencies** — Tauri commands consumed, important props, major state variables, or Rust command names exposed

### Example — React component

```tsx
// Copyright © 2026 Doug Trier / Trier OS. MIT License.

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
 *   delete_file          — remove a file or folder
 *   rename_file          — rename a file or folder
 *   run_terminal_command — execute a shell command in the terminal
 *
 * -- KEY STATE --
 *   workspacePath  — root folder open in the IDE
 *   activeFile     — the file currently open in the editor
 *   isDirty        — unsaved changes pending
 *   loadedModules  — agent-installed panels from ide-modules/
 */
```

### Example — Rust module

```rust
// Copyright © 2026 Doug Trier / Trier OS. MIT License.

//! key_store.rs — API Key Storage
//!
//! Cross-platform encrypted key storage.
//! Resolution order at runtime:
//!   1. Windows Credential Manager (DPAPI)
//!   2. macOS Keychain
//!   3. Linux Secret Service
//!   4. AES-256-GCM SQLite fallback
//!
//! Keys are NEVER returned to the React frontend. The Rust layer resolves
//! a key, uses it in a single HTTP request, then drops it immediately.
```

### What won't be accepted

```tsx
// IDE component
export default function IdeWorkspace() { ... }
```

No copyright. No context. No dependency documentation. A reviewer will ask you to add it before merge.

The bar is not "dense" — it is "clear." If your header gives a competent developer enough context to understand what the file does without reading all of it, it's good enough.

---

## 2. Architecture Principles

Understanding these will save you significant debugging time.

**All AI and data logic lives in Rust.** The React frontend never makes direct HTTP calls to AI providers. It calls Tauri commands via `invoke()`, which trigger Rust handlers that do the actual work. If you are adding an AI integration, it goes in `src-tauri/src/adapters/`.

**API keys never touch the frontend.** Keys are stored via the OS credential vault (`keyring` crate), resolved in Rust, used for a single request, and dropped. A key must never appear in a Tauri event payload, React state, `console.log`, or any log file. See SEC-1 through SEC-19 in [SECURITY.md](SECURITY.md).

**SQLite migrations are immutable.** Once a `.sql` migration file in `src-tauri/migrations/` is applied, it cannot be edited — not even to fix a typo or add a comment. The `sqlx` checksum will fail on startup and the app will refuse to launch. To change the schema, add a new migration file.

**Tauri commands are declared in `lib.rs`.** Every new `#[tauri::command]` function must be registered in the `.invoke_handler()` call in `src-tauri/src/lib.rs`. If you add a command but don't register it, the frontend `invoke()` call will fail silently.

**State is reported to the Central Brain.** Every workspace component calls `reportTabContext(tabId, summary)` from `useBrain()`. If you add a new workspace, add this call so agents have situational awareness. Follow the pattern in any existing workspace component.

**`buildUIAwarenessBlock` in `uiMap.ts` is the static navigation map.** When you add or change controls in a workspace, update the corresponding entry in `src/lib/uiMap.ts` so agents know what's available.

---

## 3. Build and Test Requirements

Before submitting a PR:

1. `npm run build` — zero TypeScript errors, zero warnings
2. `npx tsc --noEmit` — confirms types before the full build
3. Run the Playwright suite: `npx playwright test` — all tests must pass
4. If you changed any UI — test it manually against a running dev build
5. No new `console.error` or `console.warn` calls unless they are genuinely exceptional and handled

---

## 4. Pull Request Process

1. Fork the repository and create a branch — `fix/description` or `feat/description`
2. Follow the documentation standard above
3. Fill out the PR template completely, including what you tested and how
4. Submit to `main`

PRs are reviewed manually. You will get honest, direct feedback. If something needs to change, we will tell you specifically what and why. We will work with you to get it across the line.

---

## 5. What We Are Looking For

- Bug fixes with clear reproduction steps
- Performance improvements with measurable before/after
- New AI provider adapters that follow the existing adapter pattern
- New workspace modules that use the `ide-modules/` live-load system rather than requiring a rebuild
- Security improvements — especially anything in the API key path or bridge agent transport
- Better ideas: if you see a smarter architecture for something, say so in a Discussion

If you have real-world experience with AI orchestration, local model infrastructure, Tauri desktop development, or Rust async — your input is especially valuable. Open a Discussion.

---

*More AI by Trier OS is built and maintained by Doug Trier. All contributions are reviewed before merge.*
