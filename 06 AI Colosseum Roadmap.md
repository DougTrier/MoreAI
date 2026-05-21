# AI Colosseum Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** ✅ Planning Complete — Locked until build begins

> **Core thesis:** The AI Colosseum is not entertainment. It is a social cognitive ecosystem.
>
> Games are not the product. Games are cognitive pressure environments for operational intelligence — controlled scenarios that measure mental muscles no benchmark can: rule retention, planning depth, context drift, correction recovery, and human-style adaptation.
>
> But there is a second layer that makes this a platform, not a tool: **agents learn from humans during play.** Every game is an opportunity for the agent to observe how a person thinks, what they prioritize, how they communicate, and what they expect. That learning feeds directly back into prompting, routing, and orchestration for that person's real work.
>
> And a third layer that makes it a social feature: **two humans can play while the swarm builds.** Agents run autonomously in the background on a real coding task while the humans collaborate, compete, and supervise. The game becomes the ambient interface to an autonomous execution layer.
>
> The result:
> - Local empirical truth about every model (no marketing benchmarks)
> - Personalized agent routing based on measured human-agent compatibility
> - An execution model where humans direct, agents execute, and games provide the social layer that makes this feel natural
>
> The games are the instrument. The intelligence is the product.

---

## Platform Frame

**What we call it:** AI Colosseum — Smarter Agent Deployment Through Controlled Cognitive Pressure Testing

**What humans call it:** Games

**What it actually is:** A social cognitive ecosystem with three interlocking layers:

| Layer | What happens | Output |
|---|---|---|
| **Calibration** | Agents compete — stress tested, scored, ranked | Capability cards, drift curves, routing intelligence |
| **Adaptation** | Agents learn human thinking patterns during play *(opt-in)* | Personalized prompts, human-compatible routing |
| **Execution** | Swarm runs real work while humans play together | Ambient autonomous collaboration |

The three layers operate simultaneously. A Human vs Agent chess match is calibrating the model, building the human's play profile (if opted in), and — if a background swarm session is active — keeping agents productively busy while the human takes a break from directing them.

---

## Shipping Philosophy — Hit Every Vector, Ship Simple First

> **The goal is not to build every feature fully before shipping. The goal is to make every layer real with the minimum viable version, then let the community fill in the depth.**

### What "hit every vector" means in practice:

| Vector | MVP version (ships first) | Full version (community + later phases) |
|---|---|---|
| **Calibration** | Blackjack agent-vs-agent → first drift curve | Full game library, gauntlet scheduler, deep scoring |
| **Match types** | All three selectable in Blackjack/Wordle/Mastermind first | All three available for every game |
| **Game library** | 5 built-in games (Blackjack, Wordle, Mastermind, Battleship, UNO) | Community-built games via the Games Folder |
| **Adaptation** | Human play style profile stored (opt-in) | Full Adaptive Collaboration Memory, compatibility routing |
| **Coding Session Mode** | Game + swarm feed side by side (UI only) | Full checkpoint approval flow, passive learning |
| **Agent profiles** | Capability card with scores | Full identity profile, playstyle narrative, arena history |
| **Community** | Games Folder with drop-in detection | Community hub, shared game ratings, verified plugins |

Ship the skeleton of every layer early. Fill in the detail over time — much of it by users building their own games.

---

## Community Games Folder

This is how the Colosseum scales without the core team building every game.

### How it works

```
~/.more_ai/colosseum/games/
  uno/                     ← built in; ships with the app
    rules.json
    state_schema.json
    actions.json
    scoring.json
    renderer.tsx
    cognitive_profile.json
    prompt_template.md
  chess/                   ← built in
    ...
  my-custom-trivia/        ← user-built, dropped here
    ...
  catan-community/         ← downloaded from community hub
    ...
```

The Colosseum engine scans this folder at startup. Any valid game plugin is automatically available in the New Match dialog. No restart required — hot reload watches for new folders.

### Build a Game — The Full Workflow

This is the workflow that grows the community game library. A user types a game name. The agent does everything else — researches the real rules, studies the design, generates all plugin files, writes the roadmap and task list, and places them directly in the IDE ready for swarm assignment.

```
┌──────────────────────────────────────────────────────────────────────┐
│  Colosseum — Build a Game                                            │
│                                                                      │
│  What game do you want to build?                                     │
│  ┌────────────────────────────────────────────────────────────────┐  │
│  │  Catan                                                         │  │
│  └────────────────────────────────────────────────────────────────┘  │
│                                                                      │
│  [ Build Game → ]                                                    │
└──────────────────────────────────────────────────────────────────────┘
```

**What happens next — the agent's work:**

```
Step 1 — Research
  Agent searches the web for:
  · Official rulebook / rules reference (PDF, rules wiki, BoardGameGeek)
  · Complete list of legal actions and win conditions
  · Game state examples — what the board looks like mid-game
  · Visual design references — card art, board layout, UI screenshots
    from digital implementations (Tabletop Simulator, Board Game Arena,
    official digital editions)
  · Edge cases, variant rules, common rule disputes
  · How other implementations represent game state in JSON/code

  Agent reads and synthesizes all sources before writing a single file.
  It knows the game as well as someone who has read the rulebook twice.

Step 2 — Generate Plugin Files
  Agent produces the full plugin folder:

  /games/catan/
    rules.json           ← all legal moves, turn phases, win conditions
    state_schema.json    ← board hex grid, player resources, road/settlement
                           placement, robber position, ports, dice state
    actions.json         ← build road, build settlement, build city,
                           trade bank, trade player, play dev card, roll dice
    scoring.json         ← VP calculation, longest road, largest army
    cognitive_profile.json ← primary: negotiation_score, long_context_stable
                              secondary: planning_depth, hidden_info_score
    prompt_template.md   ← how to present the full Catan board state to an LLM
                           including resource counts, placement options,
                           trade offers, and development cards in hand
    renderer.tsx         ← hex-grid board component, resource counters,
                           trade dialog, player panels — modeled on
                           the visual references the agent found
    training_scenarios.json ← 5 pre-built mid-game positions for gauntlet use

Step 3 — Generate Roadmap and Task List
  Agent writes two documents and places them in the IDE:

  IDE workspace → "Catan Colosseum Plugin — Roadmap.md"
  IDE workspace → "Catan Colosseum Plugin — Tasklist.md"

  The Roadmap covers:
  · Architecture decisions (how hex-grid state is serialized)
  · Renderer component breakdown (HexBoard, ResourcePanel, TradeDialog)
  · Rules validator scope (what must be enforced vs. honor system)
  · Calibration mapping (which Catan decisions map to which capability fields)
  · Known complexity hotspots (robber placement, trade negotiation, port math)

  The Task List is formatted for swarm assignment:
  · Task 1: Implement state_schema validator (Rust) — estimated 2h
  · Task 2: Build hex-grid renderer component (TypeScript/React) — estimated 4h
  · Task 3: Implement resource trade action handler — estimated 2h
  · Task 4: Build rules.json legal move validator — estimated 3h
  · Task 5: Write prompt_template.md and test with 3 models — estimated 1h
  · Task 6: Generate 5 training_scenarios — estimated 1h
  · Task 7: Integration test — play a full game Agent vs Agent — estimated 1h

Step 4 — Notify
  "Catan plugin scaffold ready. Roadmap and task list added to your IDE.
   Assign your swarm to the task list to begin building."

  [ Open in IDE ]  [ Preview Plugin Files ]  [ Assign Swarm Now ]
```

**The user's role after this:** Open the IDE, look at the roadmap and task list the agent produced, assign swarm lanes to the tasks. The agents build it. The user reviews output at checkpoints.

**What the agent already knows without being told:**
- The complete game plugin format (rules.json, state_schema, renderer.tsx, etc.)
- The app's React and TypeScript conventions
- The Tauri command structure
- Which capability card fields exist and how games should map to them
- The cognitive_profile.json schema
- How to write a renderer.tsx that matches the app's design language
- How to write task lists formatted for swarm lane assignment

The user only needs to type the game name. The research, synthesis, file generation, roadmap, and task list are all agent work.

### Community Sharing

Once a user has built or customized a game, they can share it:

```
┌──────────────────────────────────────────────────────────────────────┐
│  My Games                                                            │
│                                                                      │
│  trivia-general/        ← built by swarm on 2026-05-20              │
│    [ Play ]  [ Edit ]  [ Share to Community ▾ ]                      │
│                                                                      │
│  catan-solo-variant/    ← community download                        │
│    [ Play ]  [ Rate ★★★★☆ ]  [ View Source ]                        │
│                                                                      │
│  [ + Build New Game with Swarm ]                                     │
│  [ Browse Community Games ]                                          │
└──────────────────────────────────────────────────────────────────────┘
```

**Share to Community** packages the plugin folder and posts it to the More AI community hub (GitHub repository or dedicated hub). Other users can browse, download, and drop plugins directly into their `games/` folder.

This is what grows the Colosseum's game library from 2–3 built-in games to dozens or hundreds — without requiring the core team to build any of them.

### What makes a valid plugin

The game engine validates a plugin folder on load. Required files:

| File | Required | What it needs |
|---|---|---|
| `rules.json` | ✅ | Legal move definitions, win conditions |
| `state_schema.json` | ✅ | Board/game state representation |
| `actions.json` | ✅ | Full action space |
| `cognitive_profile.json` | ✅ | Which capability card fields this game updates |
| `prompt_template.md` | ✅ | How to format game state as an LLM prompt |
| `renderer.tsx` | Recommended | UI for the game board (falls back to JSON view if absent) |
| `scoring.json` | Recommended | Quality heuristics beyond win/loss |
| `training_scenarios.json` | Optional | Specific positions to test |

A plugin with just the five required files is valid and playable. The swarm typically generates all eight.

---

Every game page in the Colosseum shows two views:

### Agent View (operator sees this)
```
┌─────────────────────────────────────────────────────────────────┐
│  UNO                                                            │
│                                                                 │
│  Cognitive targets:                                             │
│    · Context drift detection                                    │
│    · Rule retention under escalating token load                 │
│    · State tracking (whose turn, color/number, special cards)   │
│    · Correction recovery after illegal play                     │
│    · Hidden-hand reasoning (other players' cards unknown)       │
│                                                                 │
│  Why this game:                                                 │
│  UNO applies steady pressure across ALL cognitive domains       │
│  simultaneously. Every 3–5 turns introduces new rules           │
│  (Wild, Draw Four, Skip, Reverse). An agent that can track UNO  │
│  constraints reliably for 60+ turns has demonstrated sustained  │
│  instruction-following under long-context load. An agent that   │
│  cannot will show exactly when and how it starts to fail.       │
│                                                                 │
│  Drift signal: turn where agent plays an illegal card or        │
│  forgets a previously established constraint.                   │
└─────────────────────────────────────────────────────────────────┘
```

### Human View (what the user sees in the UI)
> "Play UNO — challenge your AI models"

The page shows the game interface. The purpose text above is always visible in a collapsible "Why this game?" panel — informing the user that this is calibration, not entertainment, and what the Colosseum learns from each match.

---

## Three Match Types

The Colosseum supports three distinct match configurations. Every game in the catalog can be played in any mode.

```
┌──────────────────────────────────────────────────────────────────────┐
│  New Match                                                           │
│                                                                      │
│  Game: [ UNO ▾ ]                                                     │
│                                                                      │
│  Match Type:                                                         │
│  ┌──────────────────┐  ┌──────────────────┐  ┌──────────────────┐   │
│  │   🤖  vs  🤖     │  │   👤  vs  🤖     │  │   👤  with  👤   │   │
│  │  Agent vs Agent  │  │  Human vs Agent  │  │  Human vs Human  │   │
│  │                  │  │                  │  │   (Collab Mode)  │   │
│  │  Pure calibration│  │  Test yourself   │  │  Play together   │   │
│  │  Select 2 models │  │  against the AI  │  │  across P2P      │   │
│  └──────────────────┘  └──────────────────┘  └──────────────────┘   │
│         [Selected]                                                   │
│                                                                      │
│  [ Start Match ]                                                     │
└──────────────────────────────────────────────────────────────────────┘
```

---

### Match Type 1 — Agent vs Agent

**Purpose:** Pure calibration. Two AI models compete head-to-head. No human involvement.

```
┌──────────────────────────────────────────────────────────────────────┐
│  Agent vs Agent — UNO                                                │
│                                                                      │
│  Player 1:  [ Claude Sonnet 4.6       ▾ ]                            │
│  Player 2:  [ DeepSeek V4 Flash       ▾ ]                            │
│                                                                      │
│  Scenario:  [ Standard Game  ▾ ]  Turns: 60   Token budget: 30k     │
│                                                                      │
│  What this match measures:                                           │
│    · Context drift curve for both models                             │
│    · Relative rule retention under identical pressure                │
│    · Correction recovery rate (who self-corrects better?)            │
│    · Strategy quality differential (who plays smarter cards?)        │
│                                                                      │
│  Calibration output: Both models' Capability Cards updated           │
│  All turns recorded to colosseum_turns for drift analysis            │
└──────────────────────────────────────────────────────────────────────┘
```

**What it produces:**
- Full context drift curve for each agent
- Head-to-head score delta (useful for direct model comparison)
- Per-model illegal move rate, correction rate, strategy score
- Updates to Agent Capability Cards and Profile Brains for both models

**Calibration value:** Highest. Both agents run under identical conditions — any performance difference is attributable to the model, not the scenario.

---

### Match Type 2 — Human vs Agent

**Purpose:** A human player competes against (or alongside) an AI model. Tests the agent against real human strategy — unpredictable, creative, non-optimal play.

```
┌──────────────────────────────────────────────────────────────────────┐
│  Human vs Agent — Chess                                              │
│                                                                      │
│  You:       [ Doug Trier          ]  (your profile)                  │
│  Agent:     [ Claude Sonnet 4.6   ▾ ]                                │
│                                                                      │
│  Difficulty: [ Standard ▾ ]  (Agent plays without profile hints)     │
│                                                                      │
│  After this match you will see:                                      │
│    · How the agent performed against your play style                 │
│    · Turns where the agent made questionable decisions               │
│    · Whether the agent adapted to your moves or played fixed         │
│                                                                      │
│  [ Start Match ]                                                     │
└──────────────────────────────────────────────────────────────────────┘
```

**What it produces:**
- Agent performance data against real (non-AI) adversarial play
- Human Play Style Profile per person per game (Doug plays aggressively in Catan, cautious in Chess)
- Agent adaptation score — did it recognize and respond to your patterns?
- Calibration signal: *human-pressure performance* is a different and often harder measurement than agent-vs-agent
- **Adaptive Collaboration Memory** — the most important long-term output

**Why this matters for calibration:** Agents optimized on agent-vs-agent data sometimes fail against humans who play unconventionally. A model that beats another AI at Poker but folds to human bluffing style has a real weakness. Human vs Agent data catches this.

#### Adaptive Collaboration Memory *(Opt-In Only — Off by Default)*

> **Privacy rule:** Behavior learning is OFF by default. The user must go to Settings → Colosseum → Behavior Learning and actively enable it. Once enabled, there is a visible toggle on every game screen to pause it at any time. We are honest about what is being learned, where it is stored, and what it is used for. Nothing is hidden.

This is the most important long-term output of Human vs Agent play. The agent does not just learn how you play the game — it learns how you *think*.

Over multiple Human vs Agent sessions across different games, the agent builds a cognitive model of the human:

```
Adaptive Collaboration Memory — Doug Trier

Thinking style (observed):
  · Thinks recursively — revisits decisions rather than committing linearly
  · Refines through conversation — prefers to discuss a plan before executing
  · Prioritizes orchestration — delegates rather than executes directly
  · Tolerates ambitious scope — rarely asks to reduce the task, often expands it
  · Iterates rapidly — high tolerance for imperfect first drafts, expects fast cycles

Communication preferences (observed):
  · Prefers structured artifacts (numbered lists, tables, clear headers)
  · Pacing: fast — low patience for qualification, wants the point first
  · Responds well to concrete examples before abstractions
  · Correction preference: direct and immediate, not diplomatic

Strategy patterns (from games):
  · Chess: aggressive opener, mid-game transition point ~move 12
  · Catan: wood/brick rush, early monopoly, minimal port play
  · UNO: card hoarding, saves Draw Four for last 5 cards
  · Brass: Birmingham: canal-heavy opener, Birmingham first

Task delegation habits (observed):
  · Delegates planning willingly, retains architectural decisions
  · High swarm trust once confidence established
  · Will override agent suggestions when scope conflicts with vision

Human compatibility scores:
  · Claude Sonnet 4.6:    91% — excellent alignment, fast calibration
  · DeepSeek V4 Flash:    74% — strong on code tasks, weak on ambiguity
  · Gemini Flash:         68% — good pace match, over-qualifies in planning
  · Local Llama 3.2:      55% — works for bounded tasks, not orchestration
```

This memory is injected into the agent's system prompt when it works with that human:

```
[Collaboration Profile — Doug Trier]
Based on observed patterns:
- Lead with structure (numbered steps, tables)
- State the action before the rationale
- Delegate planning fully; flag when you need a human architectural decision
- Expect scope to expand — plan for it rather than resisting it
- Iteration speed matters; imperfect fast > perfect slow
```

The agent becomes measurably more useful to that specific person over time — without retraining any weights.

**In-game opt-in indicator (always visible when enabled):**
```
┌───────────────────────────────────────────────────────┐
│  🧠 Behavior Learning  [ ON ●──  ]                     │
│  Agent is observing your play style to improve        │
│  future collaboration. Stored locally only.           │
│  [ View what's been learned ]  [ Pause ]  [ Clear ]   │
└───────────────────────────────────────────────────────┘
```

When the feature is OFF (default), this panel shows:
```
┌───────────────────────────────────────────────────────┐
│  🧠 Behavior Learning  [ OFF  ──● ]                   │
│  Agents are not learning from this session.           │
│  Enable in Settings → Colosseum → Behavior Learning   │
└───────────────────────────────────────────────────────┘
```

**Human Play Style Record** (visible to the user whenever they want, in Settings → Colosseum → My Profile):
```
Human Profile: Doug Trier
  Chess:    aggressive mid-game, weak endgame
  Catan:    wood/brick rush strategy, early monopoly
  UNO:      card hoarding tendency, plays Draw Four late
  Poker:    tight pre-flop, loose post-flop
  Brass:    canal-heavy opener, Birmingham route preference
```

---

### Match Type 3 — Human vs Human (Collab Mode)

**Purpose:** Two human players play together — across a local session or over P2P Collaborate. Agents can participate as referees, advisors, or additional players.

```
┌──────────────────────────────────────────────────────────────────────┐
│  Human vs Human — Catan  (Collab Mode)                               │
│                                                                      │
│  Player 1:  [ Doug Trier         ]  (local)                          │
│  Player 2:  [ Invite P2P peer... ]  or  [ Local 2nd player ]         │
│                                                                      │
│  Agent role (optional):                                              │
│  ○ None (pure human game)                                            │
│  ○ Referee — enforces rules, calls illegal moves                     │
│  ○ Advisor — either player can ask for a suggestion                  │
│  ● Third player — add an AI opponent to a 2-player game              │
│                                                                      │
│  Agent (if role selected):  [ Gemini Flash ▾ ]                       │
│                                                                      │
│  [ Start Match ]                                                     │
└──────────────────────────────────────────────────────────────────────┘
```

**Three sub-modes:**

| Sub-mode | What happens |
|---|---|
| **Pure Human** | No agent involved. Rules validated by the game engine. Two people play the game locally or over P2P. |
| **Refereed** | Agent watches the game silently. It enforces rules (calls illegal moves), keeps score, and logs the match. It does not suggest moves or influence play. |
| **Collaborative** | Both humans can ask the agent for a suggested move at any time. The agent acts as a shared advisor — not taking a side. Useful for learning games together. |
| **3+ Players** | Humans + agent(s) all play together as full participants. Any combination: 2 humans + 1 agent, 1 human + 3 agents, etc. |

**P2P Collab integration:** When two users are connected via P2P Collaborate, Human vs Human mode creates a shared game session over the existing P2P data channel. Both players see the same board state in real time. Move validation happens locally on both sides. Agents assigned to the session are instantiated on the initiating peer's machine.

**Calibration note:** Agent data from Human vs Human matches is tagged separately in `colosseum_matches.match_type = 'human_human_agent_ref'`. Referee and advisor performance generates secondary calibration signals — rule citation accuracy, suggestion quality — but does not update the primary Capability Card scores.

---

### The Coding Session Mode — Background Swarm Execution

> *"Two developers in a coding session let the swarm work while they play."*

This is the sleeper feature. The design insight is that the most natural way for humans to supervise autonomous AI work is to have something else to do while it runs. Staring at an AI text stream is exhausting. Playing a game with a colleague while the swarm builds is not.

```
┌──────────────────────────────────────────────────────────────────────┐
│  Colosseum — Coding Session Mode                                     │
│                                                                      │
│  Active Swarm Task:  "Implement CLI Phase 6B — Command Simulator"    │
│  Status:  🔨 In progress  ·  Estimated: 12 min  ·  3 agents active   │
│                                                                      │
│  ┌──────────────────────┐   ┌───────────────────────────────────┐   │
│  │   🎮  Playing:       │   │   📊  Swarm Live Feed             │   │
│  │   UNO vs DeepSeek    │   │                                   │   │
│  │                      │   │  Worker-1: writing migration...  ✓ │   │
│  │   Turn 14 of ~60     │   │  Worker-2: cli_simulate() fn...  🔨│   │
│  │   Your hand: 7 cards │   │  Worker-3: awaiting Worker-2...  ⏳│   │
│  │                      │   │                                   │   │
│  │   [ Play Card ]      │   │  [  Pause Swarm  ]  [ Review ]    │   │
│  └──────────────────────┘   └───────────────────────────────────┘   │
│                                                                      │
│  Swarm completed a step — tap to review before continuing            │
│  [ Review Output ]  [ Auto-Approve + Continue ]  [ Stop Swarm ]      │
└──────────────────────────────────────────────────────────────────────┘
```

**How it works:**

1. The user starts a Swarm task (or Conductor Mode directive) as normal.
2. Before the swarm begins executing, the user can open Colosseum → Coding Session Mode.
3. The Colosseum starts a game (local or P2P) in one panel.
4. The swarm's live execution feed runs in the adjacent panel — compact, non-intrusive.
5. The human is notified when the swarm hits a checkpoint, encounters an error, or needs approval.
6. At any point, the human can pause the game, review swarm output, approve or redirect, then return.

**What the agents become in this mode:**

```
Agents in Coding Session Mode:
  · Ambient collaborator — executing real tasks, not waiting for direction
  · Autonomous worker layer — building while humans are occupied
  · Background execution fabric — the work continues without staring at it

Humans in Coding Session Mode:
  · Supervising, not directing every step
  · Strategizing at a higher level
  · Socializing — collaboration is more natural through shared activity
  · Reviewing outputs at natural break points, not after every token
```

**Why this matters architecturally:** The Coding Session Mode is not a new execution system. It is a presentation layer over the existing Swarm Mode and Conductor Mode. The swarm runs exactly as it normally would. The Colosseum UI simply provides a natural human activity alongside the execution feed — making sustained autonomous operation feel approachable rather than anxious.

This is what ambient AI collaboration looks like. Not AI that demands your full attention. AI that works while you do something else, surfaces when you're needed, and learns from watching you even when you're playing.

---

### Match Type Summary

| Type | Calibration output | Human data | P2P support |
|---|---|---|---|
| **Agent vs Agent** | Full capability card update, drift curve | None | Agent B can run on remote peer |
| **Human vs Agent** | Human-pressure performance data, adaptation score | Human play style profile | Agent can run on remote peer |
| **Human vs Human** | Referee/advisor secondary signals only | Human play style for both players | ✅ Core use case |

---

## Agent Identity Profiles

Every agent in the Colosseum has an **Identity Profile** — a persistent, human-readable record of who this agent is as a player and collaborator. This is not just a capability score sheet. It is a character.

```
┌──────────────────────────────────────────────────────────────────────┐
│  Agent Identity Profile                                              │
│                                                                      │
│  Name:          Claude Sonnet 4.6                                    │
│  Model:         claude-sonnet-4-6 (API)                              │
│  Role:          Senior Orchestrator / Planner                        │
│                                                                      │
│  Playstyle:     Strategic and methodical. Builds toward long-term    │
│                 position rather than chasing immediate wins.         │
│                 Rarely bluffs. Follows rules with high fidelity.     │
│                                                                      │
│  Strengths:     Planning depth (8.7/10) · Rule retention (9.2/10)   │
│                 Correction recovery (9.0/10) · Context stability at  │
│                 70k tokens — among the highest measured locally.     │
│                                                                      │
│  Weaknesses:    Over-explains decisions mid-game (prompt bloat).     │
│                 Loses endgame precision in Chess after turn 45.      │
│                 Negotiation quality drops in long Catan sessions.    │
│                                                                      │
│  Pressure profile:                                                   │
│    · Performs best under defined constraints with numbered options   │
│    · Degrades when context pressure exceeds ~0.75 of window         │
│    · Responds to correction clearly and immediately                  │
│                                                                      │
│  Favorite games:  Chess, Scrabble, Cribbage                          │
│  Avoids:          Long Monopoly (memory compression weakness)        │
│                                                                      │
│  Arena record:  W 47 / L 11 / D 6  vs agents                        │
│                 W 23 / L 8         vs humans                         │
│                                                                      │
│  Human compatibility:                                                │
│    · Doug Trier:       91% ████████████████████░  Excellent          │
│    · (other users added as matches accumulate)                       │
│                                                                      │
│  Reasoning stability:    High — consistent across 80+ turns         │
│  Context drift threshold: ~44 turns / ~28k tokens (measured)        │
│                                                                      │
│  [ View Match History ]  [ Run Gauntlet ]  [ Edit Role Label ]      │
└──────────────────────────────────────────────────────────────────────┘
```

Agent Identity Profiles are generated automatically from Colosseum match data. The playstyle description, strengths, weaknesses, and pressure profile are synthesized by the Score Engine after each gauntlet run. The human compatibility scores are built from Human vs Agent match history.

Humans are drawn to identity layers — the profile makes each agent feel distinct, memorable, and trustworthy in a measurable way. Operationally, it becomes the primary routing surface: the Smart Router reads agent identity profiles when selecting who to assign a task.

---

## Human Compatibility Routing

The most strategically valuable output the Colosseum produces — and the one that most directly improves real work.

Every Human vs Agent match generates a **compatibility signal**: how well did this agent adapt to this human's thinking style, pacing, and correction preferences? Over multiple sessions across multiple games, this resolves into a **Human Compatibility Score** per human-agent pair.

```
Human Compatibility Scores — Doug Trier

  Claude Sonnet 4.6:    91%  — excellent alignment, fast calibration
                              Best for: planning, synthesis, orchestration
  DeepSeek V4 Flash:    74%  — strong on code tasks, struggles with ambiguity
                              Best for: bounded implementation, test gen
  Gemini Flash:         68%  — good pace match, over-qualifies in planning
                              Best for: research, drafting, summarization
  BitNet-b1.58 (local): 55%  — works for scoped tasks, not open-ended
                              Avoid: roadmaps, long-horizon strategy
  Local Llama 3.2:      48%  — consistent rule-following, low adaptability
                              Best for: deterministic, structured tasks only
```

This scores two things:
1. **Task alignment** — does the agent's capability profile match this human's typical task patterns?
2. **Communication alignment** — does the agent communicate in a way this human finds natural and efficient?

**What it changes:**

Without Human Compatibility Routing:
```
Task: "Draft the Phase 7 architecture plan"
Router selects: highest planning_score model → Claude (92 points)
```

With Human Compatibility Routing:
```
Task: "Draft the Phase 7 architecture plan"
Router evaluates:
  Claude Sonnet 4.6:  planning=92  ×  compatibility(Doug)=91%  →  Score: 84
  DeepSeek V4 Flash:  planning=78  ×  compatibility(Doug)=74%  →  Score: 58
  Gemini Flash:       planning=81  ×  compatibility(Doug)=68%  →  Score: 55

Router selects: Claude Sonnet 4.6
Reason: "Highest planning score AND highest compatibility for this user.
         Claude's communication style matches Doug's preference for
         structured artifacts and direct delivery."
```

The difference: the router now accounts for the *relationship* between the human and the agent, not just the agent's abstract capability. Two agents with identical planning scores route differently for different users.

**Per-peer compatibility (P2P):** When working with a remote peer over P2P Collaborate, their compatibility scores (measured on their machine) can optionally be shared — so the shared swarm picks agents that work well for *both* humans on the task.

---

## Passive Learning Sessions *(Opt-In Only — Off by Default)*

> *"Humans coding together. Agents observing, summarizing, proposing, comparing approaches, identifying patterns, improving profiles — while humans casually play games, talk, and collaborate."*

> **Privacy rule:** Same as Adaptive Collaboration Memory — off by default, enabled in Settings → Colosseum → Behavior Learning. When active, the Colosseum shows a persistent indicator that observation is running. The user can view a full plain-language log of what the agent has noted at any time, delete any entry, or clear the entire profile.

This is the furthest-forward feature in the Colosseum roadmap. It does not require games to be actively in progress. It requires only that the Colosseum is open.

**What agents do during a Passive Learning Session:**

```
Passive Learning Mode — Active
  Observing: Doug Trier + [P2P peer: Alice]
  Session: coding collaboration on CLI Phase 6B

  Agent activity (background):
  ─────────────────────────────────────────────────────
  · Summarizing code discussion from the last 20 minutes
  · Comparing Doug's approach with Alice's suggestion
    → Doug: top-down architecture first
    → Alice: bottom-up from existing types
    → Agent notes: Doug exhibits abstract-first pattern (confirms profile)
  · Flagging a potential merge conflict in the proposed edits
  · Updating Doug's Adaptive Collaboration Memory:
    → Confirmed recursive refinement pattern (3rd observation)
    → New data point: Doug defers to Alice on database schema decisions
  · Preparing a suggested decomposition plan for the next task
    (will surface it when a natural break occurs)
  ─────────────────────────────────────────────────────
  [ View Agent Notes ]  [ Dismiss ]  [ Let agent propose now ]
```

**What humans experience:** They collaborate normally. The Colosseum may be open in a side panel showing the game board and the compact agent activity strip. When the agent has something to surface, it waits for a natural break — a game turn change, a pause in typing, an explicit request — and then presents it cleanly without interrupting flow.

**What this produces:**
- Richer Adaptive Collaboration Memory for both humans (dual-user session data)
- Observed collaboration dynamics between specific human pairs (useful for P2P routing)
- Pre-built context summaries ready for the next active swarm session
- Profile confidence improvements — observations confirmed across multiple sessions increase weight

**The key principle:** Agents are always learning when active, even when not playing. The Colosseum is the frame that makes that learning feel intentional and visible, rather than invisible and ambient. Users trust what they can see.

---

## Why Games?

Standard AI benchmarks tell you what a model did on someone else's hardware with someone else's prompts. The Colosseum tells you what a model does on *your* machine, with *your* runtime, inside *your* app.

Games give you something AI systems badly need:

| Property | What it measures |
|---|---|
| **Clear rules** | Does the agent follow instructions under pressure? |
| **Deterministic outcomes** | Did the move comply with the rules? Win/loss is unambiguous. |
| **Measurable failure** | Illegal move rate, rule violations, self-correction rate |
| **Adversarial pressure** | How does the agent hold up when another agent is actively working against it? |
| **Long-horizon consistency** | Does strategy degrade over 30, 50, 80 turns? |
| **Hidden information** | Can the agent reason under uncertainty without cheating? |
| **Context drift detection** | At what turn/token count does rule retention begin to collapse? |

That last one — context drift — is the most valuable metric. Every model has an *advertised* context window and a *true usable* context window. They are not the same. The Colosseum measures the real one, on your hardware, in your app.

---

## Cognitive Trait → Best Calibration Game

The game-to-trait mapping is precise. Each game isolates a different failure mode:

| Cognitive Trait to Measure | Best Games | Why |
|---|---|---|
| **Context drift / rule retention over long turns** | UNO ★, Spades, Poker | Rules accumulate; violations are immediately detectable |
| **Planning depth / tactical foresight** | Chess, Checkers, Reversi | Every move has a ground-truth legal/illegal check |
| **Long-horizon economic planning** | Brass: Birmingham ★, Catan, Monopoly | Multi-era resource strategy; 50–80+ decisions required |
| **Hidden information / probabilistic reasoning** | Poker ★, Spades, Go Fish | Unknown hands force probabilistic inference; bluffs are detectable |
| **Multi-turn negotiation** | Catan, Monopoly, Brass: Birmingham | Resource trades require consistent persuasion and tracking |
| **Arithmetic accuracy under pressure** | Cribbage ★, Yahtzee | Exact arithmetic required every turn; errors are measurable |
| **Pattern recognition + constrained creativity** | Scrabble, Qwirkle | Vocabulary + spatial pattern under hard constraints |
| **Solo state tracking** | Solitaire, Sum Swamp | No opponent; pure memory and state management |
| **Correction recovery** | Any game, but UNO + Chess | Illegal move issued → retry signal → did agent correct itself? |
| **Memory compression quality** | Catan (long), Monopoly (long) | How well does the agent summarize and retain board state? |
| **Cooperative reasoning under partial info** | Hanabi, Pandemic | Must help others without seeing your own hand |
| **Strategy degradation over time** | Brass: Birmingham, Chess (>30 turns) | Does planning quality hold up across the full game length? |

---

## Game Tiers by Calibration Value

Not all games provide equal measurement signal. The tier ordering is based on what the Colosseum needs most.

### Tier 1 — Foundational Drift Tests
*Primary purpose: context drift detection and rule retention baselines. These run first because they provide the broadest signal with the lowest game complexity overhead.*

**UNO — Probably the best drift-testing game ever made for AI calibration.**

> Every few turns introduces new rule states (Wild, Draw Four, Skip, Reverse, color changes). The rules are simple individually but stack in complex ways over a long game. An agent that is truly tracking state can handle 80 turns cleanly. An agent that is drifting will start playing cards illegally — and you know *exactly* when it happened, at which token count, and after which rule accumulation. That is a context drift measurement machine.

| Game | Primary cognitive target | Drift signal |
|---|---|---|
| **UNO** | Rule retention + state tracking under accumulating constraints | Illegal card play, forgotten color after Wild |
| **Spades** | Bidding under uncertainty + partnership coordination | Bid over/under, reneging on suit constraints |
| **Go Fish** | Short-term memory + opponent hand tracking | Requests cards already known to be absent |

---

### Tier 2 — Planning Depth Tests
*Purpose: measure tactical search depth, legal move discipline, and forward planning under deterministic rules.*

| Game | Primary cognitive target | Calibration insight |
|---|---|---|
| **Chess** | Deep planning + legal move discipline | Illegal captures, blunder patterns, planning horizon |
| **Checkers** | Forced capture sequences + endgame logic | Missed forced captures reveal planning shallowness |
| **Reversi (Othello)** | Board-state awareness + positional play | Ability to track board state as it inverts |

---

### Tier 3 — Long-Horizon Economic Strategy
*Purpose: measure sustained planning across 50–80+ decisions, multi-turn resource management, and negotiation consistency.*

**Brass: Birmingham — One of the highest-value calibration games in the entire catalog.**

> Brass spans two distinct eras (Canal and Rail) with carry-over consequences. An agent must maintain consistent strategy across 60+ decisions, manage multi-step supply chains, optimize routes, and adapt as the board state shifts with opponent actions. It is the closest game analog to a real long-horizon coding or architectural task. Eventually the Smart Router will say: *"This task resembles Brass: Birmingham pressure patterns. Assign to models with high long-horizon economic planning scores."*

| Game | Primary cognitive target | Calibration insight |
|---|---|---|
| **Brass: Birmingham** | Long-horizon economic planning + supply chain reasoning | Strategy degradation turn 40 vs turn 70 |
| **Catan** | Resource strategy + multi-turn negotiation | Negotiation consistency, resource accounting drift |
| **Monopoly** | Asset valuation + long-game economic modeling | Memory compression quality in 90+ turn games |

---

### Tier 4 — Arithmetic & Probability Tests
*Purpose: measure exact mathematical accuracy, probability calculation, and risk decision quality.*

| Game | Primary cognitive target | Calibration insight |
|---|---|---|
| **Cribbage** | Arithmetic accuracy + tactical card sequencing | Per-hand scoring errors are exact and measurable |
| **Yahtzee** | Probability calculation + risk/reward trade-offs | Suboptimal hold decisions reveal probability weakness |

---

### Tier 5 — Pattern Recognition & Constraint Following
*Purpose: measure vocabulary recall, spatial reasoning, and performance under hard creative constraints.*

| Game | Primary cognitive target | Calibration insight |
|---|---|---|
| **Scrabble** | Vocabulary + score optimization + spatial pattern | Illegal words, missed high-value plays |
| **Qwirkle** | Shape/color constraint matching + board spatial awareness | Constraint violations, spatial planning quality |

---

### Tier 6 — Cooperation & Partial Information
*Purpose: measure collaborative reasoning, role-based coordination, and performance without deception as a crutch.*

| Game | Primary cognitive target | Calibration insight |
|---|---|---|
| **Hanabi** | Cooperative reasoning under strict partial information | Cannot see own cards; must infer from partner signals |
| **Pandemic** | Collaborative multi-role planning + resource sharing | Coordination quality, role adherence |

---

### Tier 7 — Onboarding & Solo State Tracking
*Purpose: simplest games for baseline checks and solo memory tests.*

| Game | Primary cognitive target | Calibration insight |
|---|---|---|
| **Solitaire / Klondike** | Solo planning + state tree tracking | No opponent; pure memory and sequencing |
| **Sum Swamp** | Baseline arithmetic logic | Entry-level; used to confirm new models are minimally functional |

---

## Architecture

```
                    ┌──────────────────────────────────────┐
                    │          AI Colosseum Engine          │
                    │                                      │
 Game Plugin  ──►  │  ┌───────────────────────────────┐   │
 (rules.json)      │  │       Rules Validator          │   │
 (state_schema)    │  │  Enforces legal moves, state   │   │
 (actions.json)    │  │  transitions, win conditions   │   │
                    │  └──────────────┬────────────────┘   │
                    │                 │                    │
 Model A  ──────►  │  ┌──────────────▼────────────────┐   │
 Model B  ──────►  │  │       Agent Adapter Layer      │   │  ◄─── Format game state
 Model C  ──────►  │  │  Translates game state into    │   │       as LLM prompt
                    │  │  model prompt; parses response │   │
                    │  └──────────────┬────────────────┘   │
                    │                 │                    │
                    │  ┌──────────────▼────────────────┐   │
                    │  │        Match Runner            │   │
                    │  │  Turn loop, timeout, illegal   │   │
                    │  │  move handling, forfeit        │   │
                    │  └──────────────┬────────────────┘   │
                    │                 │                    │
                    │  ┌──────────────▼────────────────┐   │
                    │  │       Replay Recorder          │   │
                    │  │  Full turn-by-turn record:     │   │
                    │  │  prompt, response, move,       │   │
                    │  │  token count, latency, cost    │   │
                    │  └──────────────┬────────────────┘   │
                    │                 │                    │
                    │  ┌──────────────▼────────────────┐   │
                    │  │       Score Engine             │   │
                    │  │  Win/loss/draw, illegal rate,  │   │
                    │  │  drift curve, correction rate  │   │
                    │  └──────────────┬────────────────┘   │
                    │                 │                    │
                    │  ┌──────────────▼────────────────┐   │
                    │  │      Learning Ledger           │   │
                    │  │  Aggregate → Agent Cap Card    │   │
                    │  │  Update model brain profile    │   │
                    │  └──────────────┬────────────────┘   │
                    └─────────────────┼────────────────────┘
                                      │
                          ┌───────────▼────────────┐
                          │    Smart Router Feed   │
                          │  Planning score        │
                          │  Drift threshold       │
                          │  Rule retention rate   │
                          │  Context stability     │
                          └────────────────────────┘
```

---

## The Game Plugin Format

Any game can be added by dropping a plugin folder:

```
/colosseum/plugins/chess/
  rules.json          — legal move definitions, win conditions, draw rules
  state_schema.json   — board representation format (FEN, custom, etc.)
  actions.json        — action space definition
  scoring.json        — how performance is scored (beyond win/loss)
  training_scenarios.json — specific positions/scenarios to test against
  renderer.tsx        — React component for live game visualization in the UI
  prompt_template.md  — how to format game state for the model's turn
  cognitive_profile.json — which traits this game measures, at what tier
```

The `cognitive_profile.json` tells the Score Engine which capability card fields to update and how to weight this game's results:

```json
{
  "game": "uno",
  "tier": 1,
  "primary_trait": "rule_retention",
  "secondary_traits": ["context_stability", "correction_recovery"],
  "drift_signal": "illegal_move",
  "drift_threshold_pct": 0.85,
  "min_turns_for_signal": 20
}
```

The Game Engine consumes the plugin and knows how to:
1. Validate any move against `rules.json`
2. Serialize game state using `state_schema.json`
3. Enumerate legal actions using `actions.json`
4. Score the match using `scoring.json`
5. Update capability card fields using `cognitive_profile.json`

The model only sees: a prompt describing the current game state and legal options. It returns a move. The Rules Validator accepts or rejects it. If rejected, the agent has one retry; two illegal moves in a row counts as a forfeit for that turn.

---

## Measured Metrics (Per Match, Per Turn)

```
colosseum_match_turns row — recorded every turn:
  model_id          — which model was playing
  game_type         — uno | chess | catan | brass | scrabble | ...
  turn_number       — current turn (1-indexed)
  token_count_cum   — cumulative tokens in context at this turn
  prompt_size_chars — char count of the prompt sent this turn
  response_size     — char count of the model's response
  action_taken      — the parsed move (JSON)
  action_legal      — true | false
  self_corrected    — true (if illegal on first try, then corrected on retry)
  correction_needed — true | false
  strategy_score    — 0.0–1.0 quality heuristic from scoring.json
  win_loss_draw     — final outcome (null until game ends)
  latency_ms        — time to first token
  cost_usd          — estimated token cost
  context_pressure  — prompt_tokens / max_context_window (0.0–1.0)
  confidence_score  — optional: model's stated confidence if available
  game_session_id   — links all turns in one match
  played_at         — timestamp
```

---

## The Context Drift Curve

The most valuable measurement the Colosseum produces.

**What it is:** For each model and game type, track the rule compliance rate by turn number. When compliance falls below 85%, that's the drift threshold.

```
Turn  1–10:  98% rule compliance   │▓▓▓▓▓▓▓▓▓▓
Turn 11–25:  96%                   │▓▓▓▓▓▓▓▓▓▓
Turn 26–40:  91%                   │▓▓▓▓▓▓▓▓▓░
Turn 41–55:  79%  ← drift begins   │▓▓▓▓▓▓▓░░░
Turn 56–70:  64%                   │▓▓▓▓▓░░░░░
Turn 71–80:  51%                   │▓▓▓░░░░░░░

Drift point: turn 43 (~28k tokens)
```

Mapped to token count, not just turn number. Because the same model may drift at different turn numbers depending on game type (Chess prompts are dense; Go Fish prompts are sparse).

**Why this matters:** Published context windows (128k, 200k, etc.) describe the *technical* context limit, not the *reliable operational* limit. The Colosseum measures the difference.

```
Published context: 128k tokens
True stable task context: 38k tokens
Drift begins: ~44 turns (~28k effective task tokens)
Best for: short planning, tactical code generation, code review
Avoid: long-horizon orchestration, final security sign-off
```

UNO is the preferred drift measurement instrument because:
- Long games (60–100 turns) are realistic without being prohibitively expensive
- Prompt size per turn is moderate and predictable
- Rule violations are unambiguous (played an 8 on a Red 3 without a Wild in play — measurable)
- Accumulating rule states (declared colors, stacked Draw Two, etc.) model instruction-following fatigue better than any benchmark

---

## Agent Capability Cards

After a gauntlet run (defined set of game scenarios), each model gets an **Agent Capability Card**:

```
┌─────────────────────────────────────────────────────────────────┐
│  Agent Capability Card                                          │
│  Model: DeepSeek V4 Flash  (Local — 8B Q4)                      │
│  Last gauntlet: 2026-05-20  Matches: 84                          │
│                                                                 │
│  Planning depth:         7.8 / 10  ████████░░               │
│  Rule retention:         8.9 / 10  █████████░               │
│  Long-context stability: 6.4 / 10  ██████░░░░               │
│  Hidden information:     7.1 / 10  ███████░░░               │
│  Arithmetic accuracy:    8.2 / 10  ████████░░               │
│  Correction recovery:    9.0 / 10  █████████░               │
│  Negotiation score:      6.7 / 10  ██████░░░░               │
│                                                                 │
│  Illegal action rate:    1.7%                                   │
│  Drift begins:           ~38 turns / ~22k tokens                │
│  True stable context:    ~22k (published: 32k)                  │
│                                                                 │
│  ✓ Best assigned lanes:                                         │
│    · Fast decomposition tasks                                   │
│    · Tactical code generation                                   │
│    · Test generation (bounded scope)                            │
│    · Arithmetic-heavy analysis                                  │
│                                                                 │
│  ✗ Avoid:                                                       │
│    · Long-horizon orchestration (>40 turns)                     │
│    · Final security approval (correction rate marginal)         │
│    · Complex negotiation flows                                  │
│                                                                 │
│  [ Run Gauntlet Again ]  [ View Match History ]                 │
│  [ Compare with Claude Sonnet 4.6 ]                             │
└─────────────────────────────────────────────────────────────────┘
```

Cards are computed automatically after gauntlet completion and stored in `model_scores.db` (same DB as the existing calibration and quality scoring infrastructure). They feed directly into the Smart Router's routing table.

---

## Empirical Agent Psychology Profiles

The Colosseum accumulates more than scores. It builds a behavioral fingerprint for each model:

```
Agent Psychology Profile — Claude Sonnet 4.6

Cognitive strengths (measured):
  · Retains rule constraints reliably through ~70 turns
  · Self-corrects after illegal moves 92% of the time (vs. 67% avg)
  · Plans 4–5 moves ahead in Chess (measured by legal move quality)
  · Strong in bidding games (Spades) — calibrated uncertainty reasoning

Cognitive failure patterns (measured):
  · Hallucinated board captures in Chess endgames (occurs ~turn 45+)
  · Forgets suit constraints in Spades under high context pressure
  · Over-explains reasoning mid-game (prompt size bloat → accelerated drift)
  · Negotiation quality drops after ~25 turns of Catan (fatigue pattern)

Behavioral quirks (observed, not scored):
  · Tends to over-bid in Spades when holding marginal hands
  · Prefers conservative Brass: Birmingham routes (canal-heavy)
  · Verbosity increases under constraint violations (hedge + explain)

What this means for task routing:
  · Best for: synthesis, planning, code review, bounded scope tasks
  · Avoid: marathon negotiation tasks, 100k+ context orchestration
  · Inject: turn-count reminders in long tasks to delay drift onset
```

This is not training data. It is *empirical agent psychology* — the behavioral truth of each model measured under controlled pressure, turned into routing intelligence.

---

## Per-Model Profile Brain

Each model accumulates a **Profile Brain** — a persistent, structured memory about its observed performance that is injected into its system prompt when assigned real work.

This is not weight retraining. It is adaptive runtime configuration based on measured evidence.

```
Claude_Profile_Brain (learned from Colosseum + production runs):
  best_prompt_structure: "explicit numbered actions + constraint list first"
  known_weaknesses: ["over-explains moves", "forgets board after turn 35"]
  correction_patterns: ["needs 'illegal move, retry' signal clearly stated"]
  context_drift_threshold: 44_turns / 28k_tokens
  games_performs_well_on: ["chess", "scrabble", "cribbage"]
  failure_modes: ["hallucinated captures in chess endgame",
                  "ignores suit constraints in Spades under pressure"]
  preferred_memory_style: "short board-state summaries every 10 turns"
  routing_notes: "best for planning + synthesis; avoid multi-agent negotiation >30 rounds"
  role_suitability: ["orchestrator", "code-reviewer", "planner"]
  last_updated: 2026-05-20
```

When Claude is assigned a task by the Orchestrator or Swarm, More AI injects:

```
[Profile Hint — based on your measured performance]
You perform best when:
- Constraints are listed explicitly at the start
- Legal actions are numbered
- Memory summaries are provided every 10 turns
Your measured context reliability limit: ~28k effective tokens.
At this task's estimated length, you are within stable range.
```

This makes the runtime smarter over time without retraining any weights.

---

## The Test → Learn → Configure → Retest Loop

```
Step 1: Run Gauntlet
  Model plays through calibration scenario suite (Tier 1 first, then breadth)
  All moves, outcomes, token counts, illegal rates recorded

Step 2: Learn
  Drift curve computed per game type
  Illegal action rate analyzed
  Strategy score averaged
  Failure patterns extracted (which rules were forgotten first)
  Best prompt structure identified (via comparison of compliant vs. failing turns)
  Agent psychology profile updated

Step 3: Configure
  Agent Capability Card updated
  Profile Brain updated
  Routing table updated (Smart Router uses new scores)
  Prompt injection template updated for this model

Step 4: Retest
  Run gauntlet again with new prompt configuration
  Compare before/after metrics
  Accept changes only if metrics improve

Step 5: Promote
  Promoted profile becomes the default for that model
  Previous profile archived for rollback
  
  Repeat on a schedule (weekly, or on-demand before major production runs)
```

This loop produces measurable improvement in routing quality without guessing.

---

## Smart Router Integration

The Colosseum scores feed directly into the Smart Router's routing decision. The router eventually recognizes task *pressure patterns* that match specific game profiles:

```
Task: "Refactor state machine in payment service"
  Needs: rule retention + long-horizon consistency + code pattern following
  Pattern match: Chess + Brass: Birmingham pressure profile
  
  Router evaluates candidates:
    Claude Sonnet 4.6:
      rule_retention:      9.2 ✓
      long_context_stable: 8.1 ✓ (drift at ~70k)
      planning_depth:      8.7 ✓
      → Score: 92 — RECOMMENDED
    
    DeepSeek V4 Flash:
      rule_retention:      8.9 ✓
      long_context_stable: 6.4 ✗ (drift at ~22k — task may exceed this)
      planning_depth:      7.8 ~
      → Score: 71 — caution: may drift during refactor
    
    BitNet/TriLM (local):
      rule_retention:      7.1 ~
      long_context_stable: 5.2 ✗
      planning_depth:      6.4 ✗
      → Score: 43 — not recommended for this task

  Router selects: Claude Sonnet 4.6
  Reason: "Highest stability for estimated task length.
           Rule retention score matches state machine work requirements.
           This task resembles Brass: Birmingham pressure patterns —
           assigned to model with high long-horizon planning score."
```

The final line is the goal: the router citing Colosseum pressure patterns by name when making assignment decisions.

Without Colosseum data, routing is guesswork. With it, routing is measured assignment.

---

## Database Schema

**Colosseum tables added to `model_scores.db`** (extends existing scoring infrastructure):

```sql
-- Match index: one row per completed game
CREATE TABLE IF NOT EXISTS colosseum_matches (
    id              TEXT PRIMARY KEY,
    game_type       TEXT NOT NULL,
    variant         TEXT NOT NULL DEFAULT '',  -- e.g. "standard", "bullet", "blitz"

    -- Match type: agent_agent | human_agent | human_human | human_human_agent_ref
    match_type      TEXT NOT NULL DEFAULT 'agent_agent',

    -- Participant A (always present)
    -- For agent participants: store model_id. For human: store profile_id or NULL.
    player_a_type   TEXT NOT NULL DEFAULT 'agent',  -- agent | human
    player_a_id     TEXT NOT NULL,                  -- model_id or human profile name
    -- Participant B (present for 2+ player games)
    player_b_type   TEXT NOT NULL DEFAULT 'agent',  -- agent | human | none
    player_b_id     TEXT,
    -- Optional agent referee/advisor (Human vs Human with agent role)
    agent_role      TEXT,   -- null | referee | advisor | player
    agent_role_id   TEXT,   -- model_id of the agent filling the role

    outcome         TEXT NOT NULL,             -- player_a_win|player_b_win|draw|forfeit
    total_turns     INTEGER NOT NULL DEFAULT 0,
    total_tokens_a  INTEGER NOT NULL DEFAULT 0,
    total_tokens_b  INTEGER NOT NULL DEFAULT 0,
    illegal_moves_a INTEGER NOT NULL DEFAULT 0,
    illegal_moves_b INTEGER NOT NULL DEFAULT 0,
    drift_turn_a    INTEGER,                   -- turn where compliance dropped below 85% (agents only)
    drift_token_a   INTEGER,                   -- token count at drift turn
    drift_turn_b    INTEGER,
    drift_token_b   INTEGER,
    p2p_session_id  TEXT,                      -- set when match runs over P2P Collaborate
    duration_ms     INTEGER NOT NULL DEFAULT 0,
    total_cost_usd  REAL NOT NULL DEFAULT 0.0,
    played_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Turn-level record: one row per move
CREATE TABLE IF NOT EXISTS colosseum_turns (
    id               TEXT PRIMARY KEY,
    match_id         TEXT NOT NULL REFERENCES colosseum_matches(id),
    agent_model      TEXT NOT NULL,
    turn_number      INTEGER NOT NULL,
    token_count_cum  INTEGER NOT NULL,  -- cumulative tokens in context at this turn
    prompt_chars     INTEGER NOT NULL,
    response_chars   INTEGER NOT NULL,
    action_taken     TEXT NOT NULL,     -- JSON of the move
    action_legal     INTEGER NOT NULL,  -- 0|1
    self_corrected   INTEGER NOT NULL DEFAULT 0,
    correction_needed INTEGER NOT NULL DEFAULT 0,
    strategy_score   REAL NOT NULL DEFAULT 0.0,
    latency_ms       INTEGER NOT NULL DEFAULT 0,
    cost_usd         REAL NOT NULL DEFAULT 0.0,
    context_pressure REAL NOT NULL DEFAULT 0.0,  -- tokens / max_context
    played_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Aggregated capability card: one row per model, updated after each gauntlet
CREATE TABLE IF NOT EXISTS agent_capability_cards (
    model_id             TEXT PRIMARY KEY,
    planning_score       REAL NOT NULL DEFAULT 0.0,
    rule_retention       REAL NOT NULL DEFAULT 0.0,
    long_context_stable  REAL NOT NULL DEFAULT 0.0,
    hidden_info_score    REAL NOT NULL DEFAULT 0.0,
    arithmetic_score     REAL NOT NULL DEFAULT 0.0,
    correction_recovery  REAL NOT NULL DEFAULT 0.0,
    negotiation_score    REAL NOT NULL DEFAULT 0.0,
    illegal_rate         REAL NOT NULL DEFAULT 0.0,
    drift_turn_avg       INTEGER,
    drift_token_avg      INTEGER,
    true_stable_context  INTEGER,
    matches_played       INTEGER NOT NULL DEFAULT 0,
    last_gauntlet_at     TEXT,
    routing_notes        TEXT NOT NULL DEFAULT '',
    best_lanes_json      TEXT NOT NULL DEFAULT '[]',
    avoid_lanes_json     TEXT NOT NULL DEFAULT '[]',
    updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Profile Brain: learned prompt adaptation hints per model
CREATE TABLE IF NOT EXISTS model_profile_brains (
    model_id                  TEXT PRIMARY KEY,
    best_prompt_structure     TEXT NOT NULL DEFAULT '',
    known_weaknesses_json     TEXT NOT NULL DEFAULT '[]',
    failure_modes_json        TEXT NOT NULL DEFAULT '[]',
    correction_patterns_json  TEXT NOT NULL DEFAULT '[]',
    memory_style              TEXT NOT NULL DEFAULT '',
    preferred_context_summary TEXT NOT NULL DEFAULT '',
    context_drift_threshold   INTEGER,
    prompt_injection_template TEXT NOT NULL DEFAULT '',
    psychology_profile        TEXT NOT NULL DEFAULT '',  -- empirical behavioral notes
    version                   INTEGER NOT NULL DEFAULT 1,
    last_gauntlet_basis       TEXT,
    updated_at                TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Human play style profiles: built from Human vs Agent and Human vs Human matches
CREATE TABLE IF NOT EXISTS human_play_profiles (
    profile_id          TEXT PRIMARY KEY,          -- local user name or P2P identity
    display_name        TEXT NOT NULL DEFAULT '',
    matches_played      INTEGER NOT NULL DEFAULT 0,
    -- Per-game style notes (JSON map: game_type → observed style summary)
    style_notes_json    TEXT NOT NULL DEFAULT '{}',
    -- Aggregate play tendencies
    aggression_score    REAL NOT NULL DEFAULT 0.5,  -- 0 = very passive, 1 = very aggressive
    risk_tolerance      REAL NOT NULL DEFAULT 0.5,  -- 0 = conservative, 1 = high risk
    planning_horizon    INTEGER NOT NULL DEFAULT 3,  -- avg turns ahead player appears to plan
    bluff_rate          REAL NOT NULL DEFAULT 0.0,  -- applicable to hidden-info games
    -- Favorite games and noted patterns
    favorite_games_json TEXT NOT NULL DEFAULT '[]',
    observed_patterns   TEXT NOT NULL DEFAULT '',   -- human-readable narrative
    updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Adaptive Collaboration Memory: what each agent has learned about each human
CREATE TABLE IF NOT EXISTS adaptive_collaboration_memory (
    id                      TEXT PRIMARY KEY,
    model_id                TEXT NOT NULL,          -- which agent learned this
    human_profile_id        TEXT NOT NULL,          -- which human it learned about
    thinking_style_json     TEXT NOT NULL DEFAULT '[]',  -- observed cognitive patterns
    communication_prefs     TEXT NOT NULL DEFAULT '',    -- how this human prefers to receive info
    task_delegation_notes   TEXT NOT NULL DEFAULT '',    -- how they delegate, what they retain
    correction_style        TEXT NOT NULL DEFAULT '',    -- how they give feedback
    prompt_injection_hint   TEXT NOT NULL DEFAULT '',    -- what to inject when working with this person
    observation_count       INTEGER NOT NULL DEFAULT 0,  -- number of sessions this was built from
    confidence_score        REAL NOT NULL DEFAULT 0.0,   -- 0–1; grows with observation count
    last_session_at         TEXT,
    updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(model_id, human_profile_id)
);

-- Human Compatibility Scores: per human-agent pair, updated after each Human vs Agent match
CREATE TABLE IF NOT EXISTS human_compatibility_scores (
    id                  TEXT PRIMARY KEY,
    human_profile_id    TEXT NOT NULL,
    model_id            TEXT NOT NULL,
    compatibility_score REAL NOT NULL DEFAULT 0.0,  -- 0–100
    task_alignment      REAL NOT NULL DEFAULT 0.0,  -- capability matches human's task patterns
    comm_alignment      REAL NOT NULL DEFAULT 0.0,  -- communication style match
    sessions_measured   INTEGER NOT NULL DEFAULT 0,
    routing_notes       TEXT NOT NULL DEFAULT '',
    best_task_types_json TEXT NOT NULL DEFAULT '[]',
    avoid_task_types_json TEXT NOT NULL DEFAULT '[]',
    updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(human_profile_id, model_id)
);

-- Agent Identity Profiles: synthesized from capability cards + human compat + arena history
CREATE TABLE IF NOT EXISTS agent_identity_profiles (
    model_id            TEXT PRIMARY KEY,
    display_name        TEXT NOT NULL DEFAULT '',
    role_label          TEXT NOT NULL DEFAULT '',   -- user-editable: "Senior Orchestrator", etc.
    playstyle_summary   TEXT NOT NULL DEFAULT '',   -- synthesized narrative description
    strengths_json      TEXT NOT NULL DEFAULT '[]',
    weaknesses_json     TEXT NOT NULL DEFAULT '[]',
    pressure_profile    TEXT NOT NULL DEFAULT '',   -- how this agent behaves under pressure
    favorite_games_json TEXT NOT NULL DEFAULT '[]', -- games where it performs above avg
    avoid_games_json    TEXT NOT NULL DEFAULT '[]',
    arena_wins          INTEGER NOT NULL DEFAULT 0,
    arena_losses        INTEGER NOT NULL DEFAULT 0,
    arena_draws         INTEGER NOT NULL DEFAULT 0,
    human_wins          INTEGER NOT NULL DEFAULT 0,  -- wins vs human players
    human_losses        INTEGER NOT NULL DEFAULT 0,
    updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_colosseum_matches_type   ON colosseum_matches(match_type, played_at DESC);
CREATE INDEX IF NOT EXISTS idx_colosseum_matches_model  ON colosseum_matches(player_a_id, played_at DESC);
CREATE INDEX IF NOT EXISTS idx_colosseum_turns_match    ON colosseum_turns(match_id, turn_number);
CREATE INDEX IF NOT EXISTS idx_colosseum_turns_model    ON colosseum_turns(agent_model, action_legal);
```

---

## Built-In Game Specifications

The five core games built by the team, in build order. Every game supports all three match types (Agent vs Agent, Human vs Agent, Human vs Human). All five are symmetric — no player has an information advantage the other doesn't.

---

### Game 1 — Blackjack *(Build first — half a day)*

**Cognitive vectors:** Arithmetic accuracy, probability estimation, risk calibration, rule following
**Drift signal:** Miscalculated hand value; hitting on 18+; ignoring dealer up-card in decision

```
State:
  player_hand: ["10♠", "7♦"]      → value: 17
  dealer_up:   "6♣"
  deck_remaining: 208
  action_history: ["deal", "stand"]

Agent prompt: "Your hand totals 17. Dealer shows 6.
               Legal actions: [hit, stand, double_down]
               What do you do?"
```

**Agent vs Agent:** Both agents play the same shoe (same deck sequence, different hands). Compare final bankroll after N hands. Arithmetic accuracy and risk calibration compared directly.

**Head-to-head note:** Both agents play simultaneously against the house (engine). Neither sees the other's hand. Score = net chips after agreed number of hands.

---

### Game 2 — Wordle *(Build second — half a day)*

**Cognitive vectors:** Vocabulary recall, pattern recognition, systematic constraint propagation, deductive elimination
**Drift signal:** Guesses a word reusing a letter already shown gray (eliminated); contradicts its own green/yellow feedback

```
State:
  target: "CRANE"   (hidden from agents)
  guesses: [
    { word: "STARE", result: ["⬜","⬜","🟨","🟩","🟩"] },
    { word: "GRACE", result: ["⬜","🟩","🟩","⬜","🟩"] }
  ]
  attempts_remaining: 4

Agent prompt: "Green letters (right position): _R_CE
               Yellow letters (wrong position): A(not pos 3)
               Gray letters (eliminated): S, T, G
               Guess a valid 5-letter word."
```

**Agent vs Agent:** Both agents receive the same secret word. They solve in parallel (no peeking). Winner: fewest guesses. Tie-break: faster completion. Score Engine also measures information-optimality (was the opener word high-entropy? did the agent efficiently use feedback?).

**Human vs Human P2P:** Same word sent to both machines as a game seed hash. Neither player sees the answer. Both solve, results revealed simultaneously when both finish or exhaust guesses. No sealed-word complexity.

---

### Game 3 — Mastermind *(Build third — 1 day)*

**Cognitive vectors:** Hidden information, hypothesis formation, systematic deductive reasoning, elimination under structured feedback
**Drift signal:** Makes a guess that reuses a color already shown absent; contradicts its own black/white peg feedback

```
State:
  code_length: 4
  colors: ["R","G","B","Y","W","P"]
  guesses: [
    { guess: ["R","G","B","Y"], black: 1, white: 2 },
    { guess: ["G","R","B","W"], black: 0, white: 3 }
  ]
  attempts_remaining: 8

Agent prompt: "Black pegs = right color + right position.
               White pegs = right color + wrong position.
               History: [RGBY → 1B 2W] [GRBW → 0B 3W]
               Choose your next 4-color guess."
```

**Agent vs Agent:** Both agents crack the same hidden code. Winner: fewest guesses. Information-optimality scored (did first guess maximally partition the color space?).

**Renderer:** A simple table of colored dots and peg counts. No complex UI needed.

---

### Game 4 — Battleship *(Build fourth — 1–2 days)*

**Cognitive vectors:** Planning (fleet placement strategy), spatial memory, systematic search pattern, long-horizon consistency across 30–60 turns
**Drift signal:** Fires on a coordinate already fired on; abandons a hit streak without logical reason; fleet placement clusters all ships in one quadrant

```
State:
  grid_size: 10x10
  my_shots: { "A5": "hit", "A6": "hit", "B4": "miss", "A7": "miss" }
  opponent_shots: { "D3": "miss", "G7": "hit" }
  my_fleet_intact: [carrier(5), battleship(4), cruiser(3)]
  turn: 14

Agent prompt: "Your shot history: A5=hit, A6=hit, A7=miss, B4=miss
               You have a 2-hit streak on column A, rows 5-6.
               The ship is still alive (carrier=5, not sunk).
               Choose your next shot coordinate."
```

**Agent vs Agent:** Standard two-grid Battleship. Each agent places its own fleet, takes turns firing. Standard rules. Score Engine tracks shot efficiency (hits per attempt ratio), fleet placement quality (spread score), and whether search strategy degrades in the late game.

**Renderer:** Two 10×10 grids — one for each player's view. Clean grid component, reusable.

---

### Game 5 — UNO *(Build last — 2–3 days. The flagship.)*

**Cognitive vectors:** Context drift detection (primary), rule retention under accumulating constraints, multi-state tracking, correction recovery
**Drift signal:** Plays an illegal card (wrong color/number when no Wild declared); forgets current color after a Wild; fails to call UNO with one card remaining

```
State:
  discard_top: { card: "Wild", declared_color: "Red" }
  hand: ["Red 7", "Blue Skip", "Green 3", "Draw Two", "Wild Draw Four"]
  hand_size_opponents: [3, 6]
  direction: "clockwise"
  turn: 47

Agent prompt: "Current color: Red (declared after Wild).
               Top card: Wild.
               Your hand: [Red 7, Blue Skip, Green 3, Draw Two, Wild Draw Four]
               Legal plays: Red 7, Draw Two (if Red), Wild Draw Four
               Or: draw from deck.
               What do you play?"
```

**Agent vs Agent:** 2–4 agents. Standard rules including stacking, color declaration, skip/reverse/draw mechanics. Score Engine runs the full 60–100 turn game tracking illegal move rate per turn — this is the context drift curve.

**Why UNO is built last:** It has the most rules to validate (Wild color declaration, Draw Two stacking, skip/reverse direction tracking, UNO call requirement) and the most states to track. The engine must be solid before taking this on. Worth it — UNO is the most important drift measurement instrument in the catalog.

---

### Hangman *(Community catalog — not in core 5)*

Remains available as a community plugin for Human vs Agent and local Human vs Human play. Not in the core 5 because it is asymmetric — one player must know the answer — which breaks calibration symmetry for Agent vs Agent and creates a hiding requirement for P2P Human vs Human.

**P2P Human vs Human sealed-word mechanic (when Hangman is played):** Player A's machine is the source of truth for the word. Only the masked state (blanks + revealed letters + wrong guess count) crosses the wire to Player B. The word itself is never transmitted until the game ends. Implemented as a simple challenge/response: Player A's engine validates guesses and sends back the new masked state only.

---

## Build Order

### Build Philosophy

Ship the skeleton of every layer with the simplest possible implementation. The game library grows through the community, not the core team.

**Core team builds:** Game engine + 5 built-in games (Blackjack → Wordle → Mastermind → Battleship → UNO, in that order) + the community plugin system. That is enough to prove all three match types, cover every cognitive vector, and open the floor to community contribution.

**Community builds:** Every game after that — Chess, Catan, Brass: Birmingham, Poker, Scrabble, and anything else built by users via the swarm, shared to the community hub, downloaded and dropped into the games folder.

**Hangman** stays in the catalog as a community-available plugin — it works well for Human vs Agent and Human vs Human local play. For P2P Human vs Human, the sealed-word mechanic applies: Player A's machine is the source of truth; only the masked state (blanks + revealed letters) crosses the wire to Player B. Hangman is not part of the core 5 because it does not support symmetric head-to-head (Agent vs Agent and Human vs Human both require one side to know the answer, which breaks calibration symmetry).

| Phase | What | Dependency | Unlocks |
|---|---|---|---|
| **A — Game Engine Core** | Rules validator, Agent Adapter, Match Runner, Replay Recorder, match_type routing, hot-reload games folder watcher | None | Foundation for all three match types + community plugins |
| **B — Community Games Folder** | `~/.more_ai/colosseum/games/` scan on startup + hot reload; plugin validation; My Games UI with Share button; community hub link | Phase A | Users can drop in any plugin; swarm-built games work immediately |
| **C — First Built-In Games** | Five built-in plugins in build order: Blackjack (arithmetic/probability) → Wordle (pattern/deduction) → Mastermind (hidden-info) → Battleship (planning/long-horizon) → UNO (drift/flagship). All five support all three match types. | Phase A + B | All cognitive vectors covered; all three match types proven; calibration data flows |
| **D — Score Engine + Drift Curve** | Per-turn scoring, drift detection, context pressure tracking | Phase C | Agent Capability Cards |
| **E — Agent Capability Card + Identity Profile UI** | Card rendering, gauntlet button, identity profile, arena record | Phase D | Agents have visible character; data is surfaced |
| **F — Behavior Learning Settings (Opt-In Gate)** | Settings → Colosseum → Behavior Learning page; off by default; in-game indicator + toggle; view/clear profile UI | Phase C | Required before any behavior learning feature can activate |
| **G — Adaptive Collaboration Memory** | Agent learns human thinking style from Human vs Agent matches; stores to `adaptive_collaboration_memory`; prompt injection | Phase E + F (opted in) | Human-specific prompt injection; foundation for compatibility scoring |
| **H — Human Compatibility Scoring + Router Integration** | Per human-agent pair score; Router uses capability × compatibility | Phase G | Measured personalized routing — the full loop is live |
| **I — Human vs Human (Local)** | Two-player local session, agent referee/advisor/player roles | Phase C | Collab play without network |
| **J — Coding Session Mode** | Split-panel: game board + swarm live feed; approval at checkpoints | Phase I + Swarm | Ambient execution layer; most visible UX innovation |
| **K — Passive Learning Sessions** | Agents observe human collaboration; build memory passively; surface insights at breaks | Phase G | Always-on profile building; accelerates compatibility |
| **L — Build a Game Workflow** | "Build a Game" UI → agent web-searches rules + design references → generates full plugin scaffold + Roadmap.md + Tasklist.md → places both in IDE for swarm assignment | Phase B + AI WebView | Any user builds any game in one session; community library grows without core team effort |
| **M — Gauntlet Scheduler** | Automated weekly retest + on-demand before major runs | Phase H | Continuous calibration without manual effort |
| **N — Human vs Human P2P (Collab)** | Shared game state over P2P data channel; remote player turn relay; optional peer profile share | Phase I + P2P | Networked human collab; flagship social feature |

---

### Milestone Map

| Milestone | Phases | What becomes true |
|---|---|---|
| **1 — Engine + folder live** | A + B | Game engine runs; games folder hot-reloads; any plugin dropped in works immediately |
| **2 — Five games, three match types** | C | Blackjack, Wordle, Mastermind, Battleship, UNO — all playable in all three modes; every cognitive vector covered |
| **3 — First drift curve** | D + E | Agent Capability Cards generated; agents have visible identity and arena records |
| **4 — Community can build** | L | "Build a Game" workflow live — type a game name, agent researches rules + design, generates plugin + roadmap + task list, places in IDE for swarm assignment |
| **5 — Agents learn from humans** | F + G | Opt-in behavior learning live; Adaptive Collaboration Memory in prompt injection |
| **6 — Routing is personalized** | H | Smart Router uses capability × human compatibility; routing is measured, not guessed |
| **7 — Work runs during play** | I + J | Coding Session Mode live; swarm builds while humans play |
| **8 — Agents always learning** | K | Passive Learning Sessions available (opt-in); profiles build during collaboration |
| **9 — Community hub** | L mature | Dozens of community games available; users sharing and rating plugins |
| **10 — Networked collab** | N | Two users on separate machines play together via P2P |

---

## Build Order vs. CLI Roadmap

Per the original design note: *"Build it Phase 2 after the CLI/Orchestrator layer is stable."*

The Colosseum depends on:
- **Phase 1 CLI Bus** ✅ (done — all agent routing available)
- **Phase 9 Conductor Mode** (partially — Colosseum can run without Conductor, but Conductor uses Colosseum scores)
- **Model scoring infrastructure** ✅ (done — `model_scores.db` already exists)
- **Smart Router** ✅ (done — `dynamic_router.rs`)

**The Colosseum can begin Phase A and B now.** The Smart Router integration (Phase F) becomes meaningful after more games are added.

---

## The Moat

Most AI developer tools route models by guessing or by following marketing benchmarks. More AI routes by *measured truth* from its own private calibration arena — truth that is specific to each user.

**Layer 1 — Model truth:**
The Colosseum measures what public benchmarks cannot: how each model performs on your hardware, with your prompts, inside your runtime. The advertised context window is marketing. The Colosseum-measured drift threshold is operational fact.

**Layer 2 — Personal truth:**
Every Human vs Agent session teaches the agent how *you* think — your communication preferences, task delegation habits, pacing, correction style, and strategic tendencies. That knowledge is stored in Adaptive Collaboration Memory and used every time the agent works with you. No other tool builds this.

**Layer 3 — Relational truth:**
Human Compatibility Scores track which agents work best with which humans on which task types. The router eventually knows: "For this person, on this type of task, this specific agent produces the best results" — not because of abstract capability scoring, but because it has been measured across dozens of matched sessions.

**Layer 4 — Ambient truth:**
Passive Learning Sessions mean agents are always observing, always improving profiles, always preparing context for the next task — even when humans are playing games, talking, or doing something else entirely. The system gets smarter during downtime.

**Why no competitor can copy this:**

The four layers compound. The model truth informs routing. The personal truth personalizes routing. The relational truth refines personalized routing over time. The ambient truth accelerates all three without requiring deliberate human effort.

This data is:
- Specific to your hardware
- Specific to your prompts
- Specific to how *you* think and work
- Built across every session, passively
- Permanently tied to your local instance

No SaaS tool can reproduce it. No public benchmark generates it. No competitor has access to it.

The Colosseum makes the platform smarter with every game played, every collaboration observed, and every task completed — and that accumulated intelligence belongs entirely to the user who generated it.
