# Build Metrics - More AI by Trier OS

**Version:** 1.0.8  
**Updated:** 2026-06-06  
**Project started:** 2026-05-12 (first commit: `c21a131`)  
**Platform:** Tauri 2 (Rust + WebView2) + React 19 + TypeScript + SQLite  
**Maintained by:** Doug Trier / Trier OS

This snapshot was refreshed from the live repository, current `dist/assets` output, `package.json`, `npm ls --depth=0`, `node scripts\scan_ipc.cjs`, and direct source-tree counts. Release installers were not regenerated during this documentation-only update.

---

## Source Code Snapshot

The active measured set excludes `node_modules`, `dist`, `src-tauri/target`, `.git`, Playwright output, test result output, and Python cache folders.

| Metric | Count |
|---|---:|
| TypeScript files (`.ts`) | 48 |
| React/TSX files (`.tsx`) | 193 |
| Rust files in active source set | 368 |
| Rust files under `src-tauri/src` | 354 |
| CSS files | 137 |
| SQL files | 292 |
| Python files in active source set | 15 |
| CommonJS scripts | 16 |
| JSON config/catalog/i18n files | 899 |
| **Active measured files** | **1,968** |

| Line Metric | Lines |
|---|---:|
| TypeScript lines | 7,459 |
| TSX lines | 85,356 |
| Rust lines | 198,161 |
| CSS lines | 48,929 |
| SQL lines | 7,460 |
| Python lines in active source set | 2,552 |
| CommonJS script lines | 1,254 |
| JSON lines | 70,970 |
| **Active measured lines** | **422,141** |
| Root Python sidecar/agent lines | 7,727 |
| **Active measured + root sidecars** | **429,868** |

---

## Architecture Snapshot

| Metric | Current |
|---|---:|
| Workspaces / `TabId` routes | 39 |
| Top-level TSX component files in `src/components` | 171 |
| Registered Rust Tauri handlers | 1,714 |
| Distinct frontend literal invokes | 932 |
| Frontend invokes missing Rust handlers | 0 |
| Rust command modules in `src-tauri/src/commands` | 262 |
| SQLite migration files | 283 |
| Latest migration | `0306_agent_policy_require_approval_default.sql` |
| Playwright spec files | 10 |
| i18n JSON files | 24 |
| Manual body translation files | 11 |

**Current navigation structure**

| Category | Count | Workspaces |
|---|---:|---|
| Create | 7 | Music Studio, Voice Studio, Video Editor, Picture Editor, Growth, Doc Creator, Doc Extractor |
| Build | 8 | IDE, Skill Builder, Orchestra, Swarm, Scheduler, Multi-App, Folder Watchers, Playbooks |
| Platform | 5 | Agents, Model Catalog, Settings, Email Reputation, Manual |
| Top-level / direct surfaces | 5+ | Chat, AI Colosseum, AI WebView, P2P Collaborate, Today's Brief |
| Deep-nav and hub surfaces | 14+ | Knowledge, Translation, Bridge, MCP, Metrics, OpenRouter, Run Intelligence, Unified Agent, External Apps, Red Team, Agent Builder, Daily Briefing, Decision Journal, Editor |

---

## Frontend Build Output

Current production assets show the Phase 12 frontend split: the app shell is much smaller, while Monaco, IDE, chat, and visualization code are deferred into route/workspace chunks.

| Asset | Bytes | MiB | Notes |
|---|---:|---:|---|
| `index-CDitm1O9.js` | 2,229,852 | 2.13 | Current app shell JS |
| `IdeWorkspace-x0K0JPlq.js` | 4,011,655 | 3.83 | Deferred IDE workspace |
| `ChatWorkspace-B95pEb4Z.js` | 961,937 | 0.92 | Deferred chat workspace |
| `ts.worker-BH9nVgjN.js` | 7,010,226 | 6.69 | Monaco TypeScript worker |
| `css.worker-DBVD8oXr.js` | 1,030,360 | 0.98 | Monaco CSS worker |
| `html.worker-CwpTb9lJ.js` | 693,161 | 0.66 | Monaco HTML worker |
| `wardley-L42UT6IY-D9Df52U6.js` | 612,514 | 0.58 | Deferred visualization dependency |

### Phase 12 Performance Delta

| Metric | Before Phase 12 | Current / After Phase 12 |
|---|---:|---:|
| Main JS bundle | 9.358 MiB | 2.126 MiB |
| Main CSS bundle | 0.914 MiB | ~0.084 MiB |
| Total JS shipped | 23.539 MiB | 23.528 MiB |
| Total CSS shipped | 0.915 MiB | 0.915 MiB |
| App shell ready average | 2,864 ms | 2,459 ms |
| DOMContentLoaded | 1,602 ms | 320 ms |
| JS heap used | 21.12 MiB | 12.27 MiB |
| DOM nodes at shell load | 12,020 | 480 |

The total JS footprint is intentionally similar because heavy functionality was deferred, not removed. The user-visible improvement is that the initial shell no longer mounts every major workspace at startup.

---

## Monaco / IDE State

Monaco is now fully local and worker-backed inside the Tauri app. The IDE uses bundled workers for editor, TypeScript/JavaScript, JSON, CSS/SCSS/LESS, and HTML services.

Current capabilities:

- Local Monaco package configuration via `loader.config({ monaco })`
- Bundled worker routing through `globalThis.MonacoEnvironment.getWorker`
- TypeScript and JavaScript diagnostics enabled
- TypeScript compiler options set for JSX, strict mode, ES2020, JSON modules, Node-style resolution, and `noEmit`
- JSON validation enabled
- CSS, SCSS, and LESS validation enabled
- HTML formatting options configured

The old `unsafe-eval` and `worker-src data:` assumptions are no longer current.

---

## Dependencies

### npm manifest counts

| Group | Count |
|---|---:|
| Production dependencies | 23 |
| Dev dependencies | 12 |

### Installed package snapshot

| Package | Installed Version |
|---|---|
| `react` | 19.2.5 |
| `react-dom` | 19.2.5 |
| `vite` | 7.3.2 |
| `@vitejs/plugin-react` | 4.7.0 |
| `typescript` | 5.8.3 |
| `@tauri-apps/api` | 2.11.0 |
| `@tauri-apps/cli` | 2.10.1 |
| `@tauri-apps/plugin-dialog` | 2.7.0 |
| `@tauri-apps/plugin-fs` | 2.5.1 |
| `@tauri-apps/plugin-opener` | 2.5.3 |
| `monaco-editor` | 0.55.1 |
| `@monaco-editor/react` | 4.7.0 |
| `@react-three/fiber` | 9.6.1 |
| `@react-three/drei` | 10.7.7 |
| `three` | 0.184.0 |
| `recharts` | 3.8.1 |
| `lucide-react` | 1.14.0 |
| `react-markdown` | 10.1.0 |
| `react-syntax-highlighter` | 16.1.1 |
| `mermaid` | 11.15.0 |
| `docx` | 9.6.1 |
| `@playwright/test` | 1.59.1 |

### Rust backend

Key crates remain Tauri 2, Tokio, SQLx, Reqwest 0.12, rustls, aes-gcm, argon2, sha2, keyring, zeroize, serde, serde_json, sysinfo, uuid, cpal, p256, dirs, and zip.

---

## Security Snapshot

| Item | Current State |
|---|---|
| CSP script policy | `script-src 'self'` |
| CSP worker policy | `worker-src 'self' blob:` |
| CSP object policy | `object-src 'none'` |
| CSP frame policy | `frame-ancestors 'none'` |
| `unsafe-eval` | Removed from production CSP |
| `worker-src data:` | Removed |
| Devtools | `false` in `tauri.conf.json` |
| Asset protocol scope | App data dirs, `$HOME/.more_ai/**`, `$HOME/.cache/more_ai/**`, and user audio/video/picture dirs |
| Filesystem capability | App/cache dirs plus standard user directories: Downloads, Documents, Desktop, Video, Picture |
| Root drive filesystem globs | Removed |
| Blanket `$HOME/**` filesystem access | Removed |
| Python sidecar binding | Local loopback by default for active sidecars |
| Python sidecar auth | 13 active sidecars accept per-session `x-more-ai-token` auth |
| API key exposure | Keys are resolved in Rust and not returned to React |
| Agent write denylist | Sensitive app config, package manifests, CI config, credentials, and capability files remain blocked |
| Audit chain | Agentic decisions remain recorded through SHA-256 chain/checkpoint mechanisms |
| Command policy | `0306_agent_policy_require_approval_default.sql` sets approval-required policy defaults |

Current CSP in `src-tauri/tauri.conf.json`:

```text
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
font-src https://fonts.gstatic.com;
img-src 'self' data: asset: http://asset.localhost https://asset.localhost;
media-src 'self' blob: asset: http://asset.localhost https://asset.localhost;
connect-src 'self' http://127.0.0.1:* asset: http://asset.localhost https://asset.localhost;
worker-src 'self' blob:;
object-src 'none';
base-uri 'none';
frame-ancestors 'none'
```

---

## Local AI Servers / Sidecars

| Server | Port | Primary Surface | Token Auth | Current Status |
|---|---:|---|---|---|
| `musicgen_server.py` | 7861 | Music Studio | Yes | Active |
| `video_server.py` | 7862 | Video/internal generation | Yes | Active |
| `voice_server.py` | 7864 | Voice Studio | Yes | Active |
| `voice_changer_server.py` | 7865 | Voice Studio | Yes | Active |
| `sfx_server.py` | 7866 | SFX/internal generation | Yes | Active |
| `translation_server.py` | 7868 | Translation | Yes | Active |
| `browser_server.py` | 7870 | AI WebView | Yes | Active |
| `image_server.py` | 7871 | Picture Editor | Yes | Active |
| `doc_extractor_server.py` | 7872 | Doc Extractor | Yes | Active |
| `dmarc_server.py` | 7873 | Email Reputation | Yes | Active |
| `embedding_server.py` | 7877 | IDE semantic search | Yes | Active |
| `bee_server.py` | dynamic | DugBee / Voice / COE | Yes | Active |
| `avatar_server.py` | dynamic | Retained sidecar | Yes | Retained; not a primary UI launcher |
| `threed_server.py` | 7867 | 3D generation legacy path | No | Retained; removed from primary UI |
| `game_asset_server.py` | 7869 | Game asset legacy path | No | Retained; removed from primary UI |

Root Python sidecar/agent files total 16 files and 7,727 lines.

---

## Testing / Verification State

Current command availability:

```powershell
npm run typecheck
npm run lint
npm run build
npm run e2e:smoke
node scripts\scan_ipc.cjs
node scripts\test_frontend_lazy_tabs_contract.cjs
node scripts\test_monaco_editor_contract.cjs
node scripts\test_ide_agent_audit_contract.cjs
node scripts\test_renderer_boundary_contract.cjs
node scripts\measure_frontend_performance.cjs
```

Document refresh checks run on 2026-06-06:

- `node scripts\scan_ipc.cjs`: 1,714 registered Rust handlers, 932 frontend literal invokes, 0 missing handlers
- Current `dist/assets` inspected for app shell and deferred workspace chunk sizes
- Current migrations inspected: 283 SQL migrations, latest `0306_agent_policy_require_approval_default.sql`
- Current CSP and capability files inspected directly
- Current Monaco worker/language-service wiring inspected directly

Phase 12 validation already completed before this documentation refresh:

- `npm run typecheck`
- `npm run lint`
- `npm run build`
- `npm run e2e:smoke`
- `node scripts\measure_frontend_performance.cjs`
- `node scripts\test_frontend_lazy_tabs_contract.cjs`
- `git diff --check`

---

## Release Installer Note

The last archived release-output note remains v1.0.8:

| Artifact | Last Archived Size | Path |
|---|---:|---|
| MSI installer | 1,039 MB | `src-tauri/target/release/bundle/msi/More AI by Trier OS_1.0.8_x64_en-US.msi` |
| NSIS EXE installer | 1,023 MB | `src-tauri/target/release/bundle/nsis/More AI by Trier OS_1.0.8_x64-setup.exe` |

Those installers were not rebuilt as part of the 2026-06-06 archive documentation update.

---

## Current Build Commands

```powershell
# Development
npm run tauri dev

# Type check only
npm run typecheck

# Production frontend build
npm run build

# Production Tauri release build on Windows
.\scripts\build-release.ps1

# Smoke E2E
npm run e2e:smoke
```

---

*More AI by Trier OS v1.0.8 - Build Metrics - Updated 2026-06-06*
