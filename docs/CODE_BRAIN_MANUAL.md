# Code Brain — Operating Manual

## Core Architecture

### 1. Frequency-Weighted Solution Cache
The Code Brain uses a sophisticated caching mechanism to instantly serve proven solutions before routing to an LLM. Solutions are stored with semantic fingerprints, tracking how often they are successfully applied (hit count) and their overall confidence weight. When a problem fingerprint is detected, the cache is consulted first.

### 2. Three-Layer Truth Architecture
Our knowledge system is strictly tiered:
- **Truth Layer**: Immutable canonical records that are never edited after insertion, only appended.
- **Recommendation Layer**: An algorithmic scoring engine that evaluates the Truth Layer and computes rankings.
- **Discourse Layer**: Transparent UI elements that surface evidence, provenance, and uncertainty to the developer.

### 3. Project DNA Profiling
Code Brain is context-aware. Upon opening a project, the system scans dependencies (e.g., `package.json`, `Cargo.toml`) and structural patterns. This DNA profile allows the system to filter solutions so you only see answers compatible with your specific framework versions and coding conventions.

### 4. Solution Lifecycle States
Solutions are not forever. They move through a strict lifecycle:
- **ACTIVE**: Recently used, passing tests.
- **DECAYING**: Stale, or subject to a dependency mismatch.
- **ARCHIVED**: No recent usage; retained but not actively surfaced.
- **DEPRECATED**: Known broken; blocked from surfacing.

### 5. Dependency-Triggered Obsolescence
When a new major or minor version of a dependency is released (or detected in your local files), Code Brain automatically flags older solutions using those dependencies as DECAYING. (Patch updates are ignored as per semver semantics).

### 6. Descriptive Not Prescriptive Display
Code Brain presents evidence, not dictates. The UI does not force "Best Solution" badges. Instead, it surfaces adoption timelines, success/failure counts, and validator notes. You review the evidence; you make the decision.

### 7. Trade-off Matrix
Every pattern evaluated by Code Brain is scored across six dimensions: Simplicity, Robustness, Bundle size, DX (Developer Experience), Type safety, and Testability. 
You can use the adjustable sliders in the UI to weight these dimensions based on your current project's priorities. The pattern order updates live based on your custom weights, and a "Based on your weights" banner confirms when custom ordering is active.

### 8. Pattern-aware Autocomplete
As you type in the Write Code tab, Code Brain monitors for common architectural problems (like state management or async fetch blocks). If a matching pattern is detected, a passive, non-blocking overlay appears showing the top 3 matching patterns, their success rates, and a quick [Copy skeleton] action. This feature can be disabled in Settings.

## Data Collection and Quality

### 9. Frictionless Reporting & Passive Capture
Code Brain intercepts runtime errors and skill compile failures to offer a quick, one-click "Log for pattern analysis" checkbox. Additionally, a frictionless 30-second prompt will occasionally ask "Did this pattern work?" with simple Yes/Partially/No buttons. You can select causes and leave notes, helping the community identify breaking points quickly.

### 10. Privacy & Zero-Knowledge Telemetry
By default, all pattern data and telemetry are **strictly local-only** and stored in your local `more_ai.db`. 
If you choose to opt-in to sharing telemetry (Settings → Governance), you will preview the exact anonymized JSON payload before it transmits.
All payloads use structural AST fingerprinting—your actual source code never leaves your machine. The system also applies a k-anonymity threshold (k≥20), suppressing any environment combinations with fewer than 20 reports to prevent targeted fingerprinting.

### 11. Failure Outcome Transparency
When viewing a pattern's failure outcome card, you won't just see a raw failure count. You will see the specific resolution method used by other developers (e.g., "added missing dep", "downgraded dependency") to bypass the issue. A `VERIFIED_PATTERN_FLAW` badge explicitly highlights a pattern with known, verified flaws, ensuring full transparency.

## Exploration and Innovation

### 12. Chaos Protocol & Bandit Exploration
Code Brain balances "Proven mode" (LCB scoring) and "Explore mode" (UCB scoring). You can toggle these states in the UI to explicitly hunt for under-explored, high-potential hidden gems rather than just taking the most adopted pattern. In standard usage, a 5% **Chaos Protocol** routing may occasionally suggest an "EXPERIMENTAL" alternative over consensus to see if it outperforms the legacy standard.

### 13. Experimental Branch Tracking & Variant Chains
If Code Brain notices you writing a novel pattern and reusing it across files, it will prompt you: "Track this pattern?". This promotes you to a Pattern Author, allowing you to name it and define its trade-offs. 
Furthermore, whenever you fork an existing solution to satisfy a new constraint, Code Brain builds a **Variant Chain DAG**. This attribution tree tracks how a pattern evolved (Original → Variant A → Variant B) and ensures the original author receives cascading credit for downstream variants.

## Integration and UX

### 14. Deadline Mode
When you don't have time to review evidence, click the "Make it work" button. **Deadline Mode** bypasses the full descriptive evidence display and immediately serves the highest-confidence solution for your current context. The system tracks these uses as "quick decisions" for your team to retrospectively review later, automatically restoring the full view after your session.

### 15. Fork vs. Follow & Decision Logging
Every pattern card offers two primary actions:
- **Follow**: Imports skeleton code and subscribes you to pattern drift alerts. If a followed pattern's success rate drops drastically (>15% in 30 days), you will receive a ⚠ ALERT in the sidebar.
- **Fork**: Prompts you for a mandatory constraint justification ("Why are you forking?") and creates a new node in the Variant DAG.
Whenever you Follow or Fork, Code Brain automatically writes a decision entry to a `codebrain.decisions.json` file in your repository root, ensuring your architectural choices are surfaced during code review.

### 16. Run Intel & Orchestra Integration
- **Run Intel**: When you run code, the system cross-references any console errors against your active Code Brain patterns. A successful run silently increments local success counts, displayed in the "Run Intel" tab.
- **Orchestra Integration**: Code Brain hooks directly into the Orchestra pipeline. The Researcher queries known patterns, the Writer receives Code Brain context injected into its prompt, and the Critic checks outputs against known failure taxonomies.

### 17. Bridge Agent P2P Sharing
You can opt-in to share anonymized pattern success rates securely with other developers using the Bridge Agent (P2P tab). Only fingerprint hashes, environment metadata, and outcomes are shared—never source code. Shared patterns appear labeled as "PEER" in your evidence mix.

> Note: Translations to Arabic, Chinese, German, Spanish, French, Italian, Japanese, Korean, Portuguese, Russian, and Hindi have been queued in the localization pipeline.
