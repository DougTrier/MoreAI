# More AI — Intent Persistence & UX Governance
*Owner: Doug Trier / Trier OS*
*Created: 2026-06-06*
*Source: Distilled from image generation design session — these laws apply to the entire platform.*

---

These are not guidelines. They are laws. Every feature in More AI must pass all of them.

---

## Law 1 — Intent Persistence

**Once the user declares intent, the system owns all setup required to fulfill it.**

Downloads, model loading, API configuration, verification, and crash recovery
should never require the user to repeat their original action.

The user declares intent once. The system fulfills it — however long setup takes.

**Applies to:** image generation, video generation, audio generation, swarm activation,
skill execution, document generation, any future creative or agentic operation.

**Test:** After any setup interruption (download, missing key, model load, crash recovery),
can the user resume without re-entering their original request?
If no → redesign the flow.

---

## Law 2 — Sovereign Rule

**Manual choices are authoritative. Automatic defaults are advisory.**

| Who decides | Authority level |
|-------------|----------------|
| User's explicit choice | Final — cannot be overridden |
| COE recommendation | Advisory — shown, not applied |
| System default | Advisory — active until overridden |

The system may:
- Choose sensible defaults
- Make recommendations
- Automate setup
- Warn about incompatibilities

The system may NOT:
- Override an explicit user choice
- Silently change a parameter the user set
- Apply a COE recommendation without user confirmation

**Applies to:** model selection, resolution, sampler, steps, CFG, output format, seed,
swarm composition, routing mode, voice model, cost controls, API routing — all parameters.

**Formulation:** *"COE may recommend. COE may not override."*

---

## Law 3 — One Mental Model

**The user should never care which subsystem is currently working.**

Multiple subsystems may be executing (download, verify, load, generate, cache, insert)
but the user sees one unified pipeline with one progress indicator.

```
Prompt Accepted
↓
Downloading Model… 45%
↓
Verifying…
↓
Loading Model…
↓
Generating… step 14/25
↓
Inserting Layer…
↓
Complete
```

Not: three different widgets for three different subsystems.
Not: a spinner that disappears and reappears in different places.
Not: progress in one panel and status in another.

**Applies to:** any multi-step operation with user-visible progress.

**Implementation note:** all states route through the same progress component.
The component doesn't know which subsystem is active — it just renders `{ label, progress }`.

---

## Law 4 — Unified Intent (Text = Voice = Agent)

**Text input and voice input are both entry points to the same intent declaration.
After intent is declared, all paths are identical.**

```
Text input  ──┐
              ├──→ Intent → Queue → Readiness → Execute → Result
Voice input ──┘
```

No branching after intent. No special cases for voice. No duplicated logic.
A spoken prompt is preserved through downloads, setup, and recovery exactly like a typed one.

**Applies to:** every feature that accepts both text and voice input.

**Test:** Can every operation that works via text also work identically via voice?
If no → the paths have diverged. Merge them at the intent layer.

---

## Human Acceptance Tests

These five questions are the acceptance criteria for every feature in More AI.
Apply them during design, code review, and manual testing.
A "yes" to any question means the flow needs to be redesigned — not adjusted.

**1. Did the user feel like they left?**
Any state transition that breaks the user's sense of continuity fails this test.
Downloads, key setup, model loading, crash recovery — none of them should feel like an exit.

**2. Did the user have to repeat themselves?**
If a user had to re-enter a prompt, re-select a model, or re-click Generate because
the system needed additional setup, intent persistence was broken.

**3. Did the system override an explicit choice?**
If the system silently changed a parameter the user set — model, resolution, seed,
routing mode, any parameter — the Sovereign Rule was violated.

**4. Was the current state obvious at all times?**
Downloading, loading, queued, generating, failed — the user should always know
what is happening without opening a log or a settings panel.

**5. Could the workflow recover without losing intent?**
Crash, missing dependency, provider outage, network drop — after recovery,
is the user's original intent still intact and ready to resume?

These questions apply to:
DugBee voice · Swarms · Orchestrator · CLI Router · Model downloads · MCP setup ·
Image generation · Video generation · Document generation · Audio generation · everything.

---

## The Intent Pipeline Pattern

This is the reusable platform pattern that emerges from Laws 1-5.
Every creative and agentic operation in More AI should eventually implement it.

```
User Input (text or voice)
        ↓
Intent Declaration
  { operation, params, model, source: 'text'|'voice'|'agent' }
        ↓
Readiness State Machine
  Ready → Downloading → Verifying → Loading → Ready
        ↓
Execution
  (operation-specific: generate image, run swarm, etc.)
        ↓
Cache + Metadata
  { result, fingerprint, params, timestamp }
        ↓
Result Delivery
  (canvas insert, message, file, etc.)
```

**Reference implementations (build in this order — extract abstraction after second):**
1. Image generation (this session — first implementation)
2. Video generation (next creative feature — extract shared abstraction after this one)

**Do not formalize the abstraction before two implementations exist.**
Prove the pattern works in the real system, then extract it.
Premature abstraction is the most common way to make the second feature harder to build.

---

## What These Laws Are NOT

These are not security rules. Security rules live in `governance/ANTIGRAVITY.md`.
These are not API contracts. Those live in `src-tauri/src/commands/`.
These are not roadmap items. Those live in the phase roadmaps.

These are experience laws — the user-facing guarantees that make More AI feel
coherent across every feature, every tab, every operation.

---

*"The user chooses. The system orchestrates."*
*— More AI design principle, crystallized 2026-06-06*
