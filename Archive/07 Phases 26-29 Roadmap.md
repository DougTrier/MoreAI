# Phases 26–29 Roadmap — Connected Platform Extensions

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** All phases implemented in code — roadmap documents the architecture and build intent  

---

## Overview

Phases 26–29 transform More AI from a standalone tool into a platform that knows who its user is, how they build software, how it evolves itself, and how to route work across all its workers from a single natural-language interface.

| Phase | Name | Status | Core capability |
|---|---|---|---|
| 26 | Social Context Hub | Built | Read-only social ingestion → versioned Style Profiles |
| 27 | Developer Context Profile | Built | GitHub read-only → project context → IDE injection |
| 28 | Self-Evolution Engine | 28A built, 28B–28C planned | Recursive schema injection + Bootstrap Skill |
| 29 | Unified Agent Interface | Built | Single intent bar orchestrating all workers |

---

## Phase 26 — Social Context Hub

### Purpose

Give agents contextual awareness of how the user communicates — not through autonomous background learning, but through explicit, versioned, inspectable Style Profiles derived from the user's social accounts on demand.

### What it is NOT

- Not autonomous learning. The AI never updates your style profile on its own.
- Not a social media poster. V1 is read-only only. No posting, no DMs, no write ops.
- Not raw social history injected into models. Agents get a derived, structured profile only — never raw social data or OAuth tokens.

### Architecture

**26A — Social Account Connector:**
- OAuth tokens stored in `keys.db` (same encrypted vault as API keys, read-only scopes)
- Settings → Social section
- Supported platforms: Twitter/X, LinkedIn, Instagram (read-only)
- Tables: `social_accounts`, `social_posts` (migration 0039)

**26B — Ingestion + Normalization:**
- On-demand read-only API pull (never background continuous sync)
- Normalized to flat `social_post` schema: platform, post_id, text, engagement, created_at
- Stored in `more_ai.db`

**26C — Style Extraction Worker:**
- Built-in Skill that takes `social_posts[]` → produces `StyleProfile` JSON
- Runs in Skill Builder sandbox with full `skill_runs` audit logging
- Version history is free: each extraction run produces a new versioned profile

**StyleProfile schema:**
```json
{
  "tone": {
    "directness": 0.8,
    "technical_depth": 0.9,
    "formality": 0.3
  },
  "patterns": {
    "opening_style": "direct statement",
    "sentence_length": "medium-short",
    "use_of_lists": "frequent"
  },
  "content_preferences": {
    "topics": ["AI", "engineering", "product"],
    "avoid": ["political commentary"]
  },
  "engagement_patterns": {
    "high_performance_formats": ["numbered lists", "technical breakdowns"],
    "posting_frequency": "2-3x/week"
  },
  "provenance": {
    "derived_from_platforms": ["twitter"],
    "post_count": 847,
    "source_hash": "sha256:abc123",
    "user_overrides": {}
  }
}
```

**26D — Context Registry UI:**
- View/diff/edit profile versions
- Active profile selector
- Injected into agent context at run time (prepended to system prompt)
- User can view, edit, disable, or regenerate any profile version

### Critical Rules

1. No continuous/background learning — always an explicit "Update Style Profile" user action
2. Every profile is versioned (style_profile_v1, v2…) with SHA-256 source hash
3. Agents receive the derived profile only — never raw social history
4. V1 = read-only only. Multiple named profiles (Personal/Brand/Product) deferred to Phase 26E.

### Database

Migration 0039 (`social_context`): `social_accounts`, `social_posts`, `style_profiles` tables.

---

## Phase 27 — Developer Context Profile

### Purpose

The IDE's killer feature: More AI understands how this project is built before it writes any code. Generic coding assistants don't have this. When a developer types "add a Tauri command," the model already knows the migration numbering convention, the command registration pattern, and which modules to update.

### What it is NOT

- Not arbitrary file reading. Scanned files in V1 are: README, ROADMAP, CLAUDE.md, Cargo.toml, package.json, and governance docs only.
- Not commit history or PR history (V1.1).
- Never injects secrets (filters .env, keys, tokens from scanned content).

### Architecture

**27A — GitHub OAuth Connector:**
- Read-only scopes only (no write access)
- Token in `keys.db`
- Settings → Integrations section
- Repo list and selection UI

**27B — Project File Scanner:**
- Reads: README, ROADMAP, CLAUDE.md, Cargo.toml, package.json, governance docs
- Phase 28A upgrade: also scans last 10 migration files + `src-tauri/src/commands/mod.rs`
- Respects Data Boundary Policies (governance system)

**27C — Context Extraction + Approval Gate:**
- Extraction pipeline: Scan → Summarize → Structure → Show diff → User approves → Inject
- User sees exactly what will be injected and can edit before confirming
- Never blindly trust extraction — approval is mandatory

**27D — IDE Injection:**
- `ProjectContext` injected into IDE system prompt
- Visible in an IDE "Context" panel
- "Re-scan Project" button re-runs extraction and shows diff before updating

**ProjectContext schema:**
```json
{
  "project_context": {
    "repo": "owner/repo",
    "stack": ["Tauri", "Rust", "React", "SQLite"],
    "architecture_rules": [
      "SQLx migrations are immutable",
      "Keys are isolated in keys.db"
    ],
    "coding_style": {
      "comment_density": "moderate",
      "error_handling": "structured Result<T, String>"
    },
    "current_priorities": ["Phase 29", "Phase 32"],
    "provenance": {
      "scanned_files": ["README.md", "Cargo.toml", "CLAUDE.md"],
      "scan_hash": "sha256:xyz789",
      "user_overrides": {}
    }
  }
}
```

### Critical Rules

1. Read-only GitHub only. No pushing, no PRs, no file writes without user approval.
2. No secrets injected into models.
3. Approval gate is mandatory — user sees and edits extracted context before injection.
4. V1 scans README/ROADMAP/CLAUDE.md/Cargo.toml/package.json/governance docs only.

### Database

Uses `project_contexts` (migration 0038) for storing extracted contexts and version history.

---

## Phase 28 — Self-Evolution Engine

### Purpose

Extend Phase 27's awareness inward — so the IDE knows More AI's own architecture as deeply as it knows a user's GitHub project. The AI can generate new modules that follow More AI's existing conventions exactly.

### Sub-phases

**28A — Recursive Schema Injection ✅ IMPLEMENTED:**
- Phase 27 scanner extended to include:
  - `migrations/*.sql` — last 10 migration files (the IDE knows the numbering convention)
  - `ANTIGRAVITY.md` — the governance constitution
  - `src-tauri/src/commands/mod.rs` — the full command registry
- These are injected alongside the user's project context

**28B — Live Feedback Loop (planned):**
- Surface performance metrics and migration state into IDE context
- "Last 3 migrations applied: 0220, 0221, 0222 — next is 0223"
- Model quality signals from `model_scores.db`
- Depends on Phase 11 (State Store) being complete

**28C — Bootstrap Skill (planned):**
- A System Template that can recreate any More AI core infrastructure module from scratch
- "Regenerate voice_extractor.rs from scratch following current conventions"
- Output passes through Phase 34 adversary review before application
- Depends on Phase 12 (Skill Builder) being complete

### Critical Rule

28A is done. 28B and 28C depend on Phase 11 (State Store) and Phase 12 (Skill Builder) being fully operational — do not build them before those dependencies are confirmed.

---

## Phase 29 — Unified Agent Interface ✅ COMPLETE

### Purpose

One natural-language command bar to route any user intent across all More AI workers. The endgame orchestration phase — "tell it what you want, it knows how to get there."

### What was built

- `src-tauri/migrations/0052_unified_agent.sql` — `intent_plans`, `intent_steps`, `shared_assets`, `quality_gate_config` tables
- `src-tauri/src/commands/unified_agent.rs` — `resolve_intent` (keyword lookup routing to 14 workers), store/list/approve/cancel intent plans, share/list/delete shared assets, get/update quality gate config
- `src/components/UnifiedAgentBar.tsx` — floating overlay (Ctrl+Shift+G), always-visible trigger button in header
- `src/components/UnifiedAgentWorkspace.tsx` — dedicated tab (3 sub-tabs: Intent Plans, Shared Assets, Quality Gates)

### Role Selection Screen (shipped alongside Phase 29)

Role-based workspace customization with 8 roles: marketing, engineering, programming, creator, research, business, product, everything. Navigation tabs filtered to role's allowed set. Role persisted to localStorage.

### Phase 29 is done. No further work needed here.

---

## Build Order for Remaining Work

| Item | Phase | Depends on | Priority |
|---|---|---|---|
| Phase 28B — Live Feedback Loop | 28 | Phase 11 ✅ State Store | Medium |
| Phase 28C — Bootstrap Skill | 28 | Phase 12 Skill Builder | Medium |
| Phase 26E — Multiple Named Profiles | 26 | 26A–26D ✅ | Low |
| Phase 27 V1.1 — PR/commit history | 27 | 27A–27D ✅ | Low |

Phase 29 is complete. Phases 26A–D and 27A–D are implemented. Phase 28A is implemented. Focus remaining work on 28B and 28C when Phase 12 is confirmed stable.
