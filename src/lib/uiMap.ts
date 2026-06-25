// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * uiMap.ts — Phase 28D: UI Awareness Layer
 * ==========================================
 * Static registry of every tab, its purpose, and its available controls.
 * `buildUIAwarenessBlock` generates a structured string injected into the
 * AI system prompt so every agent knows what instrument panel it's flying.
 *
 * Rules:
 * - This is static documentation, not live DOM inspection.
 * - Keep it in sync when new tabs or controls are added.
 * - Never include PII, keys, or runtime state here.
 */

export type UISafety = 'ask' | 'guide' | 'draft' | 'do_confirm' | 'blocked';

export type UIElementKind =
  | 'button'
  | 'input'
  | 'dropdown'
  | 'toggle'
  | 'status'
  | 'chip'
  | 'toolbar'
  | 'sidebar'
  | 'modal'
  | 'panel'
  | 'tab'
  | 'list'
  | 'editor'
  | 'upload'
  | 'link'
  | 'other';

export interface UIControl {
  element: string;
  action: string;
  kind?: UIElementKind;
  aliases?: string[];
  safety?: UISafety;
  pointTarget?: string;
  helpText?: string;
  actionRef?: string;
  componentId?: string;
  selectors?: string[];
  tauriCommands?: string[];
  stateSignals?: string[];
}

export interface UITabInfo {
  id: string;
  label: string;
  subtitle: string;
  description: string;
  controls: UIControl[];
  aliases?: string[];
  category?: string;
  routeId?: string;
  componentId?: string;
  selectors?: string[];
  accessPath?: string;
  visibleState?: string[];
  sidebars?: string[];
  modals?: string[];
  toolbars?: string[];
  dropdowns?: string[];
  statusChips?: string[];
  majorPanels?: string[];
}

export const UI_MAP: Record<string, UITabInfo> = {
  chat: {
    id: 'chat',
    label: 'Chat',
    subtitle: 'Multi-Model AI',
    description: 'Send one prompt to all selected AI models simultaneously. Responses stream side by side.',
    controls: [
      { element: 'Model selector bar', action: 'add or remove AI models that will respond to this prompt' },
      { element: 'Prompt input', action: 'type a prompt and press Enter or click Send' },
      { element: 'Send button', action: 'submit the prompt to all active models simultaneously' },
      { element: 'Brain button', action: 'open the cross-tab orchestration panel (Central Brain)' },
      { element: 'Debug Context button', action: 'attach current console errors and warnings to the prompt' },
      { element: 'New Chat button', action: 'start a fresh conversation, clearing all response panels' },
      { element: 'Continue button', action: 'ask all models to continue building on their last response' },
    ],
  },
  ide: {
    id: 'ide',
    label: 'Write Code',
    subtitle: 'AI IDE',
    description: 'Full coding environment. AI models see the file tree, open file, and terminal output. Apply File writes generated files to disk after user approval.',
    controls: [
      { element: 'Folder open button', action: 'open a project folder as the workspace root' },
      { element: 'File tree panel', action: 'browse, open, and navigate project files' },
      { element: 'Code editor panel', action: 'view and edit the currently open file' },
      { element: 'Terminal panel', action: 'run shell commands; output is included in AI context' },
      { element: 'Project Context panel', action: 'scan project files and inject them into the AI system prompt' },
      { element: 'AI prompt input', action: 'ask the AI to write or modify code; use [FILE: path] format for file generation' },
      { element: 'Apply File button', action: 'write a file the AI generated to disk after reviewing it' },
      { element: 'Debug Context button', action: 'attach current console errors and warnings to the next prompt' },
      { element: 'LLM coding model source chips', action: 'choose Local, Online API, OpenRouter, Peer API, Context, or Swarms for the IDE coding assistant', kind: 'tab', aliases: ['local chip', 'online api chip', 'openrouter chip', 'peer api chip', 'context chip', 'swarms chip', 'model source tabs'] },
      { element: 'Active coding model pill', action: 'show the selected coding model and instance count for the IDE agent', kind: 'status', aliases: ['selected coding model', 'direct model pill', 'model instance pill', 'deepseek model pill'] },
      { element: 'Update Swarm button', action: 'refresh or apply the selected named swarm template for IDE work', kind: 'button', aliases: ['update dougs swarm', 'update swarm', 'dougs swarm button'] },
      { element: 'Explorer panel', action: 'browse project folders and files in the current workspace', kind: 'sidebar', aliases: ['file explorer', 'folder tree', 'project tree', 'left file list'] },
      { element: 'Add File button', action: 'create a new file in the current project tree', kind: 'button', aliases: ['plus file', 'new file button'] },
      { element: 'Open Folder button', action: 'choose a project folder for the IDE workspace', kind: 'button', aliases: ['open project folder', 'choose folder'] },
      { element: 'Terminal tab', action: 'show the integrated terminal command input and output', kind: 'tab', aliases: ['terminal', 'command line', 'shell panel'] },
      { element: 'Inbox tab', action: 'show inbound agent messages, generated notes, or tool outputs', kind: 'tab', aliases: ['inbox', 'agent inbox'] },
      { element: 'Boot ISO button', action: 'start the bootable ISO helper from the IDE terminal area', kind: 'button', aliases: ['boot iso', 'iso button'] },
      { element: 'IDE mode tabs', action: 'switch between Conductor, Orchestrate, Manual, and information modes in the IDE agent panel', kind: 'tab', aliases: ['conductor tab', 'orchestrate tab', 'manual tab', 'info tab', 'agent mode tabs'] },
      { element: 'Conductor mode tab', action: 'let the conductor coordinate work across selected models and agent context', kind: 'tab', aliases: ['conductor', 'conductor mode'] },
      { element: 'Orchestrate mode tab', action: 'break a larger coding task into planned worker steps before execution', kind: 'tab', aliases: ['orchestrate', 'orchestration mode'] },
      { element: 'Manual mode tab', action: 'send a direct IDE agent request without automatic orchestration', kind: 'tab', aliases: ['manual mode', 'manual agent'] },
      { element: 'Plan button', action: 'ask the IDE agent to plan the coding work before running tools', kind: 'button', aliases: ['plan', 'planning button'] },
      { element: 'Write files checkbox', action: 'allow or block file writes for the current IDE agent run', kind: 'toggle', aliases: ['write files', 'allow file writes'] },
      { element: 'Run commands checkbox', action: 'allow or block terminal command execution for the current IDE agent run', kind: 'toggle', aliases: ['run commands', 'allow commands'] },
      { element: 'Auto-approve commands checkbox', action: 'automatically approve eligible terminal commands during the IDE agent run', kind: 'toggle', aliases: ['auto approve commands', 'auto approve cmds', 'auto approval'] },
      { element: 'Tool budget selector', action: 'set the maximum number of tool calls the IDE agent can use', kind: 'dropdown', aliases: ['budget selector', 'tool call budget', 'unlimited budget'] },
      { element: 'Persona selector', action: 'choose the IDE agent persona such as Auditor before running the request', kind: 'dropdown', aliases: ['persona', 'auditor persona'] },
      { element: 'AI and Notes tabs', action: 'switch the IDE right panel between AI conversation and notes', kind: 'tab', aliases: ['ai tab', 'notes tab', 'right panel tabs'] },
      { element: 'Agent action feed', action: 'show tool calls such as read_file, run_command, and agent_note as the IDE agent works', kind: 'list', aliases: ['read file cards', 'run command cards', 'agent note cards', 'tool call list'] },
      { element: 'Context selector row', action: 'choose Current File, Entire Project, Custom, or None as IDE agent context', kind: 'toolbar', aliases: ['current file context', 'entire project context', 'custom context', 'none context'] },
      { element: 'IDE agent prompt box', action: 'type the coding task or question for the IDE agent', kind: 'input', aliases: ['ask about the code box', 'agent text box', 'code question box'] },
      { element: 'Run Agent button', action: 'start the IDE agent using the selected mode, permissions, context, and model', kind: 'button', aliases: ['run agent', 'start agent', 'agent run button'] },
    ],
  },
  skills: {
    id: 'skills',
    label: 'Build a Skill',
    subtitle: 'Skill Builder',
    description: 'Build, validate, compile, and run reusable AI Skill programs. Skills are JSON-defined DAGs of AI steps with governance policies.',
    controls: [
      { element: 'New Skill button', action: 'create a new Skill definition' },
      { element: 'Skill list', action: 'browse and open existing Skills' },
      { element: 'DAG editor', action: 'define the sequence of AI steps in the Skill' },
      { element: 'Validate button', action: 'check the Skill DAG against the policy schema' },
      { element: 'Compile button', action: 'lock the Skill DAG into an immutable compiled form' },
      { element: 'Run button', action: 'execute the compiled Skill against the DAG Executor' },
    ],
  },
  orchestra: {
    id: 'orchestra',
    label: 'Orchestra',
    subtitle: 'Sequential Roles',
    description: 'Four specialized agents — Researcher, Writer, Critic, Publisher — run sequentially, each building on the previous output.',
    controls: [
      { element: 'Goal input', action: 'describe what the orchestra should produce' },
      { element: 'Role selectors', action: 'assign a specific model to each role (Researcher, Writer, Critic, Publisher)' },
      { element: 'Run button', action: 'start the sequential pipeline; each role receives the previous output' },
      { element: 'Progress panel', action: 'watch each role complete in order and see its output' },
    ],
  },
  swarm: {
    id: 'swarm',
    label: 'Swarm Mode',
    subtitle: '20+ Parallel Agents',
    description: 'Decompose a goal into 2–20+ parallel agent branches. Each branch runs simultaneously. A Conductor merges all outputs; a Verifier scores the result.',
    controls: [
      { element: 'Goal input', action: 'describe the goal to be decomposed into parallel branches' },
      { element: 'Generate Plan button', action: 'ask the Planner LLM to generate a branch structure (2–20 branches)' },
      { element: 'Branch model grid', action: 'assign a model to each branch before dispatch' },
      { element: 'Conductor selector', action: 'choose the model that will merge all branch outputs' },
      { element: 'Verifier selector', action: 'choose the model that will score the merged result (must differ from Conductor)' },
      { element: 'Approve & Dispatch button', action: 'launch all branches simultaneously in parallel' },
      { element: 'Result tab', action: 'view merged output, quality score, and per-branch attribution' },
      { element: 'History tab', action: 'browse past swarm runs and their branch-level details' },
    ],
  },
  execution: {
    id: 'execution',
    label: 'Run Intel',
    subtitle: 'Diff · Simulate · Prove',
    description: 'Execution Intelligence: diff any two workflow runs, simulate before dispatch, trace asset provenance, compute deterministic confidence scores.',
    controls: [
      { element: '24A Diff tab', action: 'select two runs and compare headers and step-level status changes' },
      { element: '24B Simulate tab', action: 'dry-run a workflow: estimate cost, VRAM, and check policy before dispatching' },
      { element: '24C Provenance tab', action: 'record and query the lineage graph of any run' },
      { element: '24D Confidence tab', action: 'compute a deterministic 0–100 confidence score with a SHA-256 audit hash' },
    ],
  },
  scheduler: {
    id: 'scheduler',
    label: 'Scheduler',
    subtitle: 'Calendar & Cron',
    description: 'Schedule workflows on cron expressions with model-update policy, budget caps, approval gates, and a confidence-score circuit breaker.',
    controls: [
      { element: 'Calendar tab', action: 'month grid showing scheduled and past runs per day' },
      { element: 'Schedules tab', action: 'list all schedules with pause/resume/delete and per-job run history' },
      { element: 'New Schedule tab', action: 'create a schedule with cron expression, model-update policy, and budget cap' },
      { element: 'Approve button', action: 'approve a pending-approval run before it executes' },
      { element: 'Re-enable button', action: 'manually re-enable a suspended schedule after reviewing the circuit breaker alert' },
    ],
  },
  music: {
    id: 'music',
    label: 'Generate Music',
    subtitle: 'ACE-Step Studio',
    description: 'Generate full music tracks locally using ACE-Step. Upload reference audio, describe the style, generate and download.',
    controls: [
      { element: 'Prompt input', action: 'describe the music style, genre, mood, and instrumentation' },
      { element: 'Reference audio upload', action: 'upload a WAV/MP3 to guide the style of generation' },
      { element: 'Generate button', action: 'start local music generation via ACE-Step' },
      { element: 'Download button', action: 'download the generated audio file' },
    ],
  },
  voice: {
    id: 'voice',
    label: 'Voice Studio',
    subtitle: 'Voice Studio',
    description: 'Save voice profiles for music reference conditioning. XTTS speech generation is unavailable until its reviewed runtime is bundled.',
    controls: [
      { element: 'Voice sample upload', action: 'upload 10-30 seconds of clean audio as a reusable voice profile' },
      { element: 'Music reference selector', action: 'use a saved profile as vocal reference audio in Music Studio' },
      { element: 'Voice Clone section', action: 'shows the XTTS unavailable release boundary' },
      { element: 'Voice Changer demo', action: 'test local audio routing with passthrough processing' },
    ],
  },
  growth: {
    id: 'growth',
    label: 'Content & Growth',
    subtitle: 'Growth Engine',
    description: 'SEO tools, content repurposing, YouTube scripts, newsletter generation, and campaign planning.',
    controls: [
      { element: 'Campaign selector', action: 'pick a growth workflow (YouTube, SEO, Newsletter, etc.)' },
      { element: 'Prompt input', action: 'describe the topic or content to generate' },
      { element: 'Generate button', action: 'run the selected growth workflow' },
    ],
  },
  knowledge: {
    id: 'knowledge',
    label: 'Knowledge Base',
    subtitle: 'Local RAG',
    description: 'Chat with your own documents offline. Upload PDFs, notes, or code. All retrieval is local — no cloud.',
    controls: [
      { element: 'Upload document button', action: 'add a PDF, text file, or code file to the knowledge base' },
      { element: 'Chat input', action: 'ask questions about your uploaded documents' },
      { element: 'Cite sources toggle', action: 'include document excerpts in the AI response' },
    ],
  },
  translation: {
    id: 'translation',
    label: 'Translation',
    subtitle: 'Real-Time AI Translation',
    description: 'Live meeting and call translation overlay using local models. No audio leaves the device.',
    controls: [
      { element: 'Source language selector', action: 'choose the language being spoken' },
      { element: 'Target language selector', action: 'choose the output translation language' },
      { element: 'Start Capture button', action: 'begin capturing audio from the selected input device' },
      { element: 'Overlay toggle', action: 'show or hide the translation overlay on screen' },
    ],
  },
  ai: {
    id: 'ai',
    label: 'AI Models',
    subtitle: 'Model Registry',
    description: 'The single source of truth for all AI model connections. Add, configure, and manage every model endpoint here.',
    controls: [
      { element: 'Add Model button', action: 'register a new AI model (local Ollama, OpenAI-compatible, Anthropic, etc.)' },
      { element: 'Model list', action: 'view and edit all registered models' },
      { element: 'Enable/Disable toggle', action: 'activate or deactivate a model for use in Chat and IDE' },
      { element: 'API key field', action: 'store the encrypted API key for cloud models (stored in OS credential vault)' },
      { element: 'OpenRouter tab', action: 'browse and add 100+ cloud models via OpenRouter' },
    ],
  },
  metrics: {
    id: 'metrics',
    label: 'Metrics',
    subtitle: 'System Health',
    description: 'Real-time CPU, RAM, GPU metrics, connected peer nodes, and the AI intelligence feed.',
    controls: [
      { element: 'System metrics panel', action: 'view live CPU%, RAM usage, swap, and process count' },
      { element: 'Connected Nodes panel', action: 'see Bridge Agent peer connections and their latency' },
      { element: 'Intelligence Feed panel', action: 'view model upgrade suggestions and dismiss or apply them' },
    ],
  },
  settings: {
    id: 'settings',
    label: 'Settings',
    subtitle: 'Configuration',
    description: 'Governance policies, execution profiles, API integrations, terminal configuration, and agent tokens.',
    controls: [
      { element: 'Governance tab', action: 'set cost ceilings, model policies, and ethical guardrails' },
      { element: 'Models tab', action: 'configure advanced model routing and fallback settings' },
      { element: 'Performance tab', action: 'view live system metrics and resource usage' },
      { element: 'Services tab', action: 'manage API keys for external services' },
      { element: 'Integrations tab', action: 'connect social accounts and developer profiles' },
      { element: 'Tokens tab', action: 'generate and revoke API tokens for headless agent access' },
      { element: 'Progress tab', action: 'view your learning pathway and feature adoption milestones' },
    ],
  },
  bridge: {
    id: 'bridge',
    label: 'Bridge Agent',
    subtitle: 'Distributed Compute',
    description: 'Connect to peer More AI instances for distributed model execution and P2P compute sharing.',
    controls: [
      { element: 'Peer address input', action: 'enter the address of another More AI Bridge Agent to connect to' },
      { element: 'Connect button', action: 'establish a P2P connection to the remote instance' },
      { element: 'Peer list', action: 'view connected peers and their available models' },
    ],
  },
  mcp: {
    id: 'mcp',
    label: 'MCP',
    subtitle: 'Model Context Protocol',
    description: 'Connect to external MCP servers or expose local models as an MCP server for other tools.',
    controls: [
      { element: 'Add MCP Server button', action: 'register an external MCP server endpoint' },
      { element: 'Server list', action: 'view connected MCP servers and their tool lists' },
      { element: 'Expose Local Models toggle', action: 'run the local MCP server to expose More AI models to external clients' },
    ],
  },
  agent: {
    id: 'agent',
    label: 'Unified Agent',
    subtitle: 'Tell it what you want',
    description: 'Single natural-language command bar that orchestrates all internal workers (video, music, voice, 3D, writing, knowledge, workflows, and more) automatically.',
    controls: [
      { element: 'Command bar', action: 'type what you want to accomplish in plain language' },
      { element: 'Run button', action: 'dispatch the command to the appropriate workers' },
      { element: 'Shared Assets panel', action: 'browse files produced by previous agent runs' },
      { element: 'Quality Gate settings', action: 'set thresholds that must pass before outputs are accepted' },
    ],
  },
  apps: {
    id: 'apps',
    label: 'External Apps',
    subtitle: 'App Registry',
    description: 'Authorize external desktop applications (FFmpeg, Blender, DaVinci Resolve, GIMP, etc.) as governed workers with declared capability contracts.',
    controls: [
      { element: 'Registry tab', action: 'view all registered external apps and their authorization status' },
      { element: 'Add App tab', action: 'register a new external app with a capability contract (allowed/blocked actions)' },
      { element: 'Execution Log tab', action: 'view cross-app execution history and output paths' },
    ],
  },
  multiapp: {
    id: 'multiapp',
    label: 'Multi-App Pipeline',
    subtitle: 'Pipeline Engine',
    description: 'Chain internal workers and external apps into governed, SHA-256-hashed multi-step pipelines. Pre-flight approval gate shows every step before any worker runs.',
    controls: [
      { element: 'Pipelines tab', action: 'list all pipeline definitions with run counts and status' },
      { element: 'Builder tab', action: 'create or edit a pipeline by adding internal or external app steps' },
      { element: 'Run History tab', action: 'view all pipeline runs with step progress and lineage hashes' },
      { element: 'Run button (per pipeline)', action: 'trigger pre-flight plan and approval gate before executing' },
    ],
  },
  adversary: {
    id: 'adversary',
    label: 'Red Team',
    subtitle: 'Security Swarm',
    description: 'Adversarial Security Swarm — deterministic red-team layer. Detects prompt injection, CVE class patterns, credential exposure, and dependency risk before any output executes. Zero LLM calls.',
    controls: [
      { element: 'Content type selector', action: 'set the content type (code / plan / query / config / text) before scanning' },
      { element: 'Content input', action: 'paste the AI-generated output to analyse' },
      { element: 'Run Adversary Check button', action: 'trigger deterministic security scan and display SecurityReport' },
      { element: 'Save to Audit Log button', action: 'persist the report to the database for compliance history' },
      { element: 'Report History tab', action: 'view all saved SecurityReports with verdict and finding counts' },
    ],
  },
  manual: {
    id: 'manual',
    label: 'Manual',
    subtitle: 'User Guide',
    description: 'Built-in documentation covering every feature and how to use it.',
    controls: [
      { element: 'Section list', action: 'navigate to any section of the manual' },
      { element: 'Search', action: 'find topics within the manual' },
    ],
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    subtitle: 'Model Catalog',
    description: 'Browse 100+ cloud AI models available through OpenRouter. Add any model to your registry with one click.',
    controls: [
      { element: 'Search input', action: 'filter models by name or provider' },
      { element: 'Add to Registry button', action: 'add a model to the local Model Registry for use in Chat and IDE' },
      { element: 'Sync Catalog button', action: 'refresh the model list from OpenRouter' },
    ],
  },
  colosseum: {
    id: 'colosseum',
    label: 'AI Colosseum',
    subtitle: 'Cognitive Arena',
    description: 'AI models compete in available games (Blackjack, Wordle, Battleship, UNO, Chess, and Monopoly) to earn Role Badges and calibration scores. Fast Battleship quick play supports You vs Computer without a model turn; model-driven matches remain separate.',
    controls: [
      { element: 'Arena sub-tab', action: 'overview of active matches and system health' },
      { element: 'Games sub-tab', action: 'browse and launch available games for calibration matches' },
      { element: 'Agents sub-tab', action: 'view and manage calibrated agent profiles and capability scores' },
      { element: 'Matches sub-tab', action: 'history of all completed and in-progress agent matches' },
      { element: 'Analytics sub-tab', action: 'drift curves and performance trends across calibration runs' },
      { element: 'Leaderboard sub-tab', action: 'ranked agents by calibration score and match performance' },
      { element: 'Settings sub-tab', action: 'configure match rules and agent assignment' },
      { element: 'PLAY button', action: 'start a match using this game to calibrate the selected agent' },
      { element: 'COE Play mode dock', action: 'show whether COE Play mode is on, the selected role, active match state, and turn guardrails', safety: 'guide', aliases: ['coe play', 'play mode', 'game assistant'] },
      { element: 'COE Play role selector', action: 'choose whether COE acts as opponent, teammate, coach, narrator, or rules explainer', safety: 'guide', aliases: ['be my coach', 'be narrator', 'play against me'] },
      { element: 'Start Play Mode button', action: 'turn on COE Play mode for game-only interaction; it does not enable productivity Do actions', safety: 'guide', aliases: ['start play mode', 'turn on play mode'] },
      { element: 'Stop Play Mode button', action: 'turn off COE Play mode and stop game participation', safety: 'guide', aliases: ['stop play mode', 'stop playing'] },
    ],
  },
  webview: {
    id: 'webview',
    label: 'AI WebView',
    subtitle: 'Shared Operational Browser',
    description: 'A real WebView2 browser pop-out controlled from the app where you and the AI co-navigate. The pop-out runs as a separate Tauri WebView2 bridge context. COE may use URL, title, navigation state, and approved selected text by default; visible page inspection and page actions require separate explicit approval.',
    controls: [
      { element: 'Back / Forward buttons', action: 'navigate browser history' },
      { element: 'Refresh button', action: 'reload the current page' },
      { element: 'URL / search bar', action: 'enter a URL or search phrase — the AI can also navigate here' },
      { element: 'READ ONLY toggle', action: 'set the AI to observe mode — it can read the page but not click or navigate' },
      { element: 'You are in control toggle', action: 'you drive navigation; the AI observes and assists' },
      { element: 'Open in Pop-out', action: 'open this page in a separate floating window beside the main app' },
      { element: 'COE Web Bridge dock', action: 'shows the WebView COE permission state and explains that the pop-out is a separate Tauri WebView2 bridge context' },
      { element: 'Let COE inspect this page?', action: 'approve or revoke visible page-text inspection for COE; hidden DOM and private form fields stay excluded', safety: 'do_confirm', aliases: ['inspect page', 'let coe read page', 'read visible page'] },
      { element: 'Let COE act on this page?', action: 'approve or revoke separate click/type/navigation permission for COE; sensitive pages still require exact-action confirmation', safety: 'do_confirm', aliases: ['act on page', 'click page', 'fill web form'] },
      { element: 'User-approved selected text', action: 'paste selected text from the pop-out and approve it before COE can use it', safety: 'draft', aliases: ['selected text', 'use highlighted text'] },
      { element: 'Summarize Visible Page button', action: 'prepare a page summary only after inspect permission is approved', safety: 'guide', aliases: ['summarize page', 'what does this page say'] },
      { element: 'Show COE Guide Overlay button', action: 'show a non-clicking visual guide overlay inside the pop-out WebView', safety: 'guide', aliases: ['point on page', 'guide overlay'] },
      { element: 'Draft Form Text Only button', action: 'draft form text inside More AI without typing into the web page until the user confirms', safety: 'draft', aliases: ['draft form', 'write web reply'] },
      { element: 'Agent Action Feed', action: 'log of AI navigation actions and observations on this page' },
    ],
  },
  p2p: {
    id: 'p2p',
    label: 'Collaborate',
    subtitle: 'P2P Session',
    description: 'Real-time encrypted peer-to-peer session with another human. Includes encrypted human chat, shared agent chat, push-to-talk WebRTC audio, shared document editor, and model selection for joint AI sessions.',
    controls: [
      { element: 'Generate Invite Code button', action: 'create a session code to share with a collaborator' },
      { element: 'Join Session input', action: 'enter a 6-character code to connect to a collaborator session' },
      { element: 'Human Chat panel', action: 'encrypted real-time messages between you and your collaborator' },
      { element: 'Agent Chat panel', action: 'share an AI agent session visible to both participants' },
      { element: 'Hold to Talk button', action: 'hold to speak via WebRTC push-to-talk audio; release to transmit' },
      { element: 'Always On toggle', action: 'keep the microphone open continuously instead of push-to-talk' },
      { element: 'New Document button', action: 'create a shared document visible to both participants' },
      { element: 'Model source pills (API / Local / etc.)', action: 'filter which AI models to use in the shared agent session' },
    ],
  },
  editor: {
    id: 'editor',
    label: 'Video Editor',
    subtitle: 'Session Polish',
    description: 'AI-assisted video editor for polishing and publishing recorded sessions. Supports timeline editing with Text, Video, Voice, and Music tracks. Features Auto-Caption (Whisper), AI Polish, and Export Video.',
    controls: [
      { element: 'My Recordings panel', action: 'browse and select recorded sessions to edit' },
      { element: 'Timeline (Text track)', action: 'add and position text overlays' },
      { element: 'Timeline (Video track)', action: 'trim and arrange video clips' },
      { element: 'Timeline (Voice track)', action: 'manage AI-generated or recorded voice audio' },
      { element: 'Timeline (Music track)', action: 'add background music; Generate Music opens Music Studio' },
      { element: 'Auto-Caption (Whisper) button', action: 'transcribe speech to captions using the local Whisper model' },
      { element: 'AI Polish button', action: 'run AI-assisted quality improvements on the current edit' },
      { element: 'Export Video button', action: 'render and save the final video file' },
    ],
  },
  folderwatchers: {
    id: 'folderwatchers',
    label: 'Folder Watchers',
    subtitle: 'Automated Drops',
    description: 'Watch a local folder and trigger an AI agent automatically when files are dropped into it. Supports rule-based routing to different Skills or agents per file type.',
    controls: [
      { element: 'Add Watcher button', action: 'configure a new folder watch with trigger rules and target skill' },
      { element: 'Watcher list', action: 'view active folder watchers and their status' },
      { element: 'Pause / Resume toggle', action: 'temporarily stop a watcher without deleting it' },
      { element: 'Run History', action: 'see every file that triggered a watcher and the result' },
    ],
  },
  playbooks: {
    id: 'playbooks',
    label: 'Playbooks',
    subtitle: 'YAML Smart Contracts',
    description: 'Define governed multi-step agent workflows as self-optimizing YAML Smart Contracts. Compile, analyze, and auto-parallelize execution plans.',
    controls: [
      { element: 'New Playbook button', action: 'create a new YAML playbook definition' },
      { element: 'Playbook list', action: 'browse and open existing playbooks' },
      { element: 'Compile button', action: 'validate and lock the playbook into an immutable compiled form' },
      { element: 'Analyze button', action: 'run static analysis to detect parallelizable steps' },
      { element: 'Run button', action: 'execute the compiled playbook' },
    ],
  },
  emailrep: {
    id: 'emailrep',
    label: 'Email Reputation',
    subtitle: 'DMARC Monitor',
    description: 'Local-first DMARC monitoring, domain reputation scoring, and email authentication analysis. Check SPF, DKIM, and DMARC alignment for any domain. Free and built in.',
    controls: [
      { element: 'Domain input', action: 'enter a domain name to analyse its email reputation' },
      { element: 'Check button', action: 'run DMARC, SPF, and DKIM lookup for the domain' },
      { element: 'Results panel', action: 'view reputation score, record details, and actionable recommendations' },
    ],
  },
  piceditor: {
    id: 'piceditor',
    label: 'Picture Editor',
    subtitle: 'Image Studio',
    description: 'Simple image editor for everyone. Import, crop with 50+ platform presets, add text overlays, adjust brightness/contrast/saturation, resize, rotate, flip, and export as PNG/JPEG/WEBP.',
    controls: [
      { element: 'Import button', action: 'open an image from disk or drop one onto the canvas' },
      { element: 'Crop tool', action: 'crop to a custom size or pick a platform preset from the dropdown' },
      { element: 'Text tool', action: 'type text and click the image to place it; hover to remove' },
      { element: 'Adjustments tool', action: 'slide brightness, contrast, saturation, temperature, sharpness sliders; Auto Enhance is one click' },
      { element: 'Resize & Rotate tool', action: 'set width/height in pixels, rotate, flip, choose DPI for print/web' },
      { element: 'Export buttons', action: 'save as PNG, JPEG, or WEBP with a Save As dialog' },
    ],
  },
  doccreator: {
    id: 'doccreator',
    label: 'Doc Creator',
    subtitle: 'Documents & Diagrams',
    description: 'AI-driven document and schematic creator. Create professional resumes, proposals, SOPs, invoices, and technical schematics through conversation. Multi-profile with PIN protection. Documents build live as you talk.',
    controls: [
      { element: 'Profile selector', action: 'choose which profile to use (each is PIN-protected)' },
      { element: 'Document type dropdown', action: 'select the type of document or schematic to create' },
      { element: 'Chat window', action: 'talk to the AI — answer questions to build your document, or speak refinements' },
      { element: 'Document preview', action: 'see the live document as it builds; highlight any section to refine it' },
      { element: 'Save button', action: 'save the current document with version history' },
      { element: 'Source material zone', action: 'drop files or URLs as reference material for the AI' },
    ],
  },
  docextractor: {
    id: 'docextractor',
    label: 'Doc Extractor',
    subtitle: 'Folder → Excel',
    description: 'Extract structured data from a folder of documents (PDF, Word, text) and export the results to an Excel spreadsheet automatically.',
    controls: [
      { element: 'Folder select button', action: 'choose the folder of documents to process' },
      { element: 'Schema editor', action: 'define which fields to extract from each document' },
      { element: 'Extract button', action: 'run extraction across all documents in the folder' },
      { element: 'Export to Excel button', action: 'save the extracted data as an .xlsx file' },
    ],
  },
  agents: {
    id: 'agents',
    label: 'Agents LLM/API',
    subtitle: 'Connections',
    description: 'Central hub for all AI model connections: API providers (Anthropic, OpenAI, Google, DeepSeek, etc.), Ollama local models, MCP tool servers, Bridge Agent peers, and External Apps. Add keys, manage connections, and configure routing from one place.',
    controls: [
      { element: 'API providers tab', action: 'add API keys for Anthropic, OpenAI, Google, DeepSeek, xAI, Mistral, and more' },
      { element: 'Ollama tab', action: 'manage local model downloads and configure the Ollama server' },
      { element: 'MCP Servers tab', action: 'connect agents to external MCP tools: databases, GitHub, Slack, web search' },
      { element: 'Bridge tab', action: 'connect to peer More AI instances for distributed compute' },
      { element: 'External Apps tab', action: 'authorize desktop apps (FFmpeg, Blender, etc.) as governed pipeline workers' },
    ],
  },
  catalog: {
    id: 'catalog',
    label: 'Catalog',
    subtitle: 'Model Index',
    description: 'Unified curated catalog of all supported API models with pricing, context window sizes, and capability metadata. Browse, filter, and add any model to Chat with one click.',
    controls: [
      { element: 'Search / filter bar', action: 'filter models by provider, capability, or price' },
      { element: 'Add to Chat button', action: 'add the selected catalog model directly to the Chat model bar' },
      { element: 'Model detail panel', action: 'view context window size, pricing per token, and capability flags' },
    ],
  },
  journal: {
    id: 'journal',
    label: 'Thinking Timeline',
    subtitle: 'Journal',
    description: 'Chronological memory and reflection surface for user notes, thinking sessions, and saved AI context. It helps the user review what happened and continue previous work.',
    controls: [
      { element: 'Timeline list', action: 'browse recent notes, reflections, and thinking sessions' },
      { element: 'Entry detail panel', action: 'read the selected memory or timeline item' },
      { element: 'Search / filter input', action: 'find prior entries by topic, date, or phrase' },
      { element: 'New note button', action: 'draft a new journal note before saving it' },
      { element: 'Delete / archive action', action: 'remove or archive an entry after confirmation' },
    ],
  },
  briefing: {
    id: 'briefing',
    label: "Today's Brief",
    subtitle: 'Daily Context',
    description: 'Daily briefing workspace that summarizes recent app activity, pending work, reminders, active services, and useful next actions for the user.',
    controls: [
      { element: "Today's Brief button", action: 'open the daily briefing workspace from the global toolbar' },
      { element: 'Refresh briefing button', action: 'regenerate the briefing from current local app context' },
      { element: 'Pending work panel', action: 'review incomplete tasks, active runs, and items needing attention' },
      { element: 'System status chips', action: 'see local service, model, and connectivity status at a glance' },
      { element: 'Open related surface links', action: 'jump to the workspace related to a briefing item' },
    ],
  },
  webagent: {
    id: 'webagent',
    label: 'Browser Agent',
    subtitle: 'Automated Web Workspace',
    description: 'Agent-assisted browser automation workspace. It is separate from AI WebView and is used when a governed web agent needs to inspect or operate a page with explicit user permission.',
    controls: [
      { element: 'Browser viewport', action: 'show the current page the web agent is inspecting or controlling' },
      { element: 'Task input', action: 'describe the browser task the agent should attempt' },
      { element: 'Run browser agent button', action: 'start the browser automation task after required approval' },
      { element: 'Stop button', action: 'cancel the current browser agent run' },
      { element: 'Permission / action log panel', action: 'review inspected URLs, blocked actions, and approved browser actions' },
    ],
  },
};

// ── Navigation guide ───────────────────────────────────────────────────────────
// Reflects the actual top navigation bar structure of the app:
//   Standalone top-level tabs: CHAT · AI COLOSSEUM · AI WEBVIEW · COLLABORATE
//   Dropdown menus: BUILD ▾  CREATE ▾  PLATFORM ▾

const NAV_SECTIONS: Array<{ label: string; standalone?: boolean; tabs: string[]; accessHint?: string }> = [
  { label: 'CHAT (standalone tab)',        standalone: true,  tabs: ['chat'] },
  { label: 'BUILD (dropdown menu)',        standalone: false, tabs: ['ide', 'skills', 'orchestra', 'swarm', 'scheduler', 'multiapp', 'folderwatchers', 'playbooks'] },
  { label: 'AI COLOSSEUM (standalone tab)', standalone: true, tabs: ['colosseum'] },
  { label: 'AI WEBVIEW (standalone tab)',   standalone: true, tabs: ['webview'] },
  { label: 'COLLABORATE (standalone tab)',  standalone: true, tabs: ['p2p'] },
  { label: 'CREATE (dropdown menu)',        standalone: false, tabs: ['music', 'voice', 'editor', 'piceditor', 'growth', 'doccreator', 'docextractor'] },
  { label: 'PLATFORM (dropdown menu)',      standalone: false, tabs: ['agents', 'catalog', 'settings', 'emailrep', 'manual'] },
  {
    label: 'GLOBAL TOOLBAR AND HOME SURFACES',
    standalone: false,
    tabs: ['briefing', 'agent', 'journal'],
    accessHint: "Use the global toolbar buttons such as Today's Brief, Tell it what you want, Home Screen, Brain, or the Manual links that point to these surfaces.",
  },
  {
    label: 'PLATFORM HUB AND SETTINGS-LINKED SURFACES',
    standalone: false,
    tabs: ['ai', 'metrics', 'knowledge', 'translation', 'openrouter', 'bridge', 'mcp', 'apps', 'adversary', 'webagent'],
    accessHint: 'Open Platform, then use Agents LLM/API, Settings, Manual, Brain, or a hub card such as Connect AI, Browse Models, Bridge Agent, MCP Servers, Ext. Apps, or Usage & Cost.',
  },
];

const TAB_ALIASES: Record<string, string[]> = {
  chat: ['ask models', 'multi model chat', 'prompt area', 'conversation', 'talk to ai'],
  journal: ['thinking timeline', 'journal', 'notes', 'memory timeline', 'saved thoughts', 'past thinking'],
  briefing: ["today's brief", 'daily brief', 'daily briefing', 'morning brief', 'status summary', 'what needs attention'],
  ide: ['code editor', 'write code', 'coding', 'programming', 'monaco', 'developer workspace', 'files'],
  skills: ['skill builder', 'build a skill', 'build skill', 'custom skill', 'skill workflow'],
  orchestra: ['orchestrate', 'sequential agents', 'researcher writer critic publisher'],
  swarm: ['parallel agents', 'agent swarm', 'create swarm', 'swarm run'],
  scheduler: ['calendar', 'cron', 'scheduled workflow', 'automation schedule'],
  multiapp: ['pipeline', 'pipeline engine', 'external app pipeline', 'multi app'],
  folderwatchers: ['folder watcher', 'watch folder', 'automated drops', 'drop folder'],
  playbooks: ['yaml', 'smart contract', 'playbook'],
  music: ['song maker', 'lyrics', 'style prompt', 'music studio', 'generate song', 'make music'],
  voice: ['voice studio', 'tts', 'clone voice', 'speech', 'sound fx', 'transcribe'],
  editor: ['video editor', 'session polish', 'edit video'],
  piceditor: ['picture editor', 'image editor', 'photo editor', 'crop image', 'resize image'],
  growth: ['grow content', 'content engine', 'seo', 'newsletter', 'youtube script'],
  doccreator: ['document creator', 'create document', 'make a document', 'schematic creator', 'resume builder'],
  docextractor: ['document extractor', 'extract docs', 'folder to excel', 'pdf to excel', 'spreadsheet extractor'],
  agents: ['connect ai', 'api keys', 'llm api', 'talk to selector setup', 'model connections', 'chatgpt', 'chat gtp', 'openai key', 'openai model', 'gpt model'],
  catalog: ['model catalog', 'browse models', 'model index', 'pricing', 'model list', 'chatgpt models', 'gpt models', 'openai models'],
  settings: ['preferences', 'configuration', 'services', 'governance', 'local llm settings'],
  emailrep: ['email reputation', 'dmarc', 'spf', 'dkim', 'domain reputation'],
  manual: ['help', 'docs', 'documentation', 'guide', 'user manual'],
  colosseum: ['games', 'ai games', 'arena', 'play games', 'calibration games'],
  webview: ['web page', 'browser', 'internet page', 'ai browser', 'webview', 'pop out browser', 'pop-out browser'],
  p2p: ['collaborate', 'peer to peer', 'p2p', 'human chat', 'agent chat', 'shared session'],
  openrouter: ['openrouter', 'browse cloud models', 'router models'],
  bridge: ['bridge agent', 'peer compute', 'distributed compute'],
  mcp: ['mcp servers', 'tools', 'model context protocol'],
  apps: ['external apps', 'app registry', 'desktop apps'],
  agent: ['unified agent', 'tell it what you want', 'command bar'],
  execution: ['run intel', 'execution intelligence', 'diff simulate prove'],
  adversary: ['red team', 'security check', 'adversary', 'prompt injection scan'],
  webagent: ['browser agent', 'web agent', 'automated browser', 'browser automation', 'web automation'],
  knowledge: ['knowledge base', 'local rag', 'documents chat'],
  translation: ['translate', 'translation', 'live translation'],
  metrics: ['usage', 'usage and cost', 'metrics', 'system health'],
};

const CONTROL_ALIASES: Record<string, string[]> = {
  'chat:Prompt input': ['message box', 'type message', 'chat box', 'ask box', 'prompt box'],
  'chat:Send button': ['send', 'submit', 'ask models'],
  'chat:Model selector bar': ['model bar', 'model pills', 'selected models', 'chatgpt', 'chat gtp', 'openai model', 'gpt', 'gpt model', 'model choice'],
  'ide:AI prompt input': ['agent prompt', 'coding prompt', 'ask ide', 'ask coding agent'],
  'ide:Code editor panel': ['editor', 'monaco', 'current file', 'code window'],
  'music:Prompt input': ['style box', 'style prompt', 'music prompt'],
  'music:Generate button': ['create track', 'make song', 'generate music'],
  'voice:TTS input': ['text to speech box', 'voice text', 'say this'],
  'webview:URL / search bar': ['address bar', 'url bar', 'search bar', 'website box'],
  'webview:Open in Pop-out': ['pop out', 'pop-out', 'open in new window', 'separate browser'],
  'p2p:Human Chat panel': ['human chat', 'chat with person', 'collaborator chat'],
  'p2p:Agent Chat panel': ['agent chat', 'ask agent', 'shared ai chat'],
  'agents:API providers tab': ['api keys', 'openai key', 'anthropic key', 'google key', 'chatgpt key', 'chat gtp key', 'gpt key'],
  'ai:Add Model button': ['add chatgpt', 'add chat gtp', 'add gpt', 'add openai model', 'register openai model'],
  'catalog:Search / filter bar': ['find chatgpt', 'find gpt', 'search openai model', 'browse gpt models'],
  "briefing:Today's Brief button": ['daily brief', 'open today brief', 'morning summary'],
  'journal:Search / filter input': ['find memory', 'search notes', 'search journal'],
  'webagent:Run browser agent button': ['start browser automation', 'run web agent', 'use browser agent'],
  'settings:Governance tab': ['governance', 'policy', 'guardrails'],
  'manual:Search': ['manual search', 'find in manual', 'documentation search'],
};

const SURFACE_COMPONENTS: Record<string, string> = {
  chat: 'ChatWorkspace',
  p2p: 'P2PCollaborateWorkspace',
  webview: 'AIWebViewWorkspace',
  colosseum: 'ColosseumWorkspace',
  journal: 'ThinkingTimeline',
  briefing: 'DailyBriefingWorkspace',
  editor: 'VideoEditorWorkspace',
  ide: 'IdeWorkspace',
  ai: 'ModelRegistry / ModelPerformancePanel',
  music: 'MusicWorkspace',
  voice: 'VoiceWorkspace',
  skills: 'SkillBuilderWorkspace',
  growth: 'GrowthWorkspace',
  knowledge: 'KnowledgeWorkspace',
  translation: 'TranslationWorkspace',
  bridge: 'BridgeWorkspace',
  mcp: 'McpWorkspace',
  metrics: 'MetricsWorkspace',
  openrouter: 'OpenRouterWorkspace',
  settings: 'SettingsWorkspace',
  orchestra: 'OrchestraModeWorkspace',
  swarm: 'SwarmModeWorkspace',
  execution: 'ExecutionIntelligenceWorkspace',
  scheduler: 'SchedulerWorkspace',
  agent: 'UnifiedAgentWorkspace',
  agents: 'AgentsHubWorkspace',
  catalog: 'CatalogWorkspace',
  apps: 'ExternalAppsWorkspace',
  multiapp: 'MultiAppPipelineWorkspace',
  adversary: 'AdversaryWorkspace',
  webagent: 'BrowserWorkspace',
  folderwatchers: 'FolderWatcherWorkspace',
  playbooks: 'PlaybooksWorkspace',
  docextractor: 'DocExtractorWorkspace',
  piceditor: 'PictureEditorWorkspace',
  doccreator: 'DocCreatorWorkspace',
  emailrep: 'EmailReputationWorkspace',
  manual: 'ManualWorkspace',
};

const SURFACE_SELECTOR_CANDIDATES: Record<string, string[]> = {
  chat: ['[data-testid="chat-workspace"]', '.chat-workspace'],
  ide: ['[data-testid="ide-workspace"]'],
  ai: ['[data-testid="model-registry"]'],
  metrics: ['[data-testid="metrics-workspace"]'],
  settings: ['[data-testid="settings-workspace"]'],
  manual: ['[data-manual-tab]'],
  p2p: ['text=Human Chat', 'text=Agent Chat'],
  webview: ['text=AI WebView', 'text=READ ONLY'],
  colosseum: ['text=AI Colosseum'],
  music: ['text=My Songs', 'text=Create Track'],
  voice: ['text=Voice Studio'],
  agents: ['.agents-hub', 'text=Agents LLM/API'],
};

const GLOBAL_APP_CHROME_CONTROLS: UIControl[] = [
  { element: 'Top navigation bar', action: 'move between Chat, Build, AI Colosseum, AI WebView, Collaborate, Create, and Platform surfaces' },
  { element: 'COE button', action: 'turn the Cognitive Operating Environment on or off from the persistent COE command bar', tauriCommands: ['coe_set_enabled', 'coe_set_active_tab'] },
  { element: 'COE info button', action: 'open the explanation of what COE does and how it works from the persistent COE command bar' },
  { element: 'COE command bar', action: 'type a screen-aware COE request from any surface when COE is on' },
  { element: 'COE permission mode selector', action: 'choose Ask, Guide, Draft, Do, or Play mode before sending a COE request' },
  { element: 'COE context chip', action: 'show the current human-facing surface context COE will use for this request' },
  { element: 'COE Brain status chip', action: 'show which Talk To model or dedicated COE Brain will answer COE requests' },
  { element: 'COE Brain settings', action: 'choose whether COE follows the current Talk To model or uses a dedicated COE Brain' },
  { element: 'COE Brain mode selector', action: 'switch COE between Use current Talk To and Use dedicated COE Brain' },
  { element: 'Dedicated COE Brain selector', action: 'choose a specific DugBee local skill, BitNet, Ollama, API, catalog, or bridge model for COE' },
  { element: 'Speak COE replies toggle', action: 'turn DugBee spoken read-back for typed COE replies on or off for silent typed mode' },
  { element: 'COE Send button', action: 'submit the typed COE request through DugBee to the active Talk To brain' },
  { element: 'COE History button', action: 'open the COE and DugBee conversation history drawer' },
  { element: 'DugBee Ask box', action: 'talk or type to DugBee using the selected Talk To brain', tauriCommands: ['bee_get_response', 'bee_log_turn', 'bee_get_history'] },
  { element: 'Talk To selector', action: 'choose which local, BitNet, Ollama, API, catalog, or bridge model DugBee speaks through' },
  { element: "Today's Brief button", action: 'open the daily context briefing' },
  { element: 'Guided Mode button', action: 'switch the chat experience into or out of simplified guided mode' },
  { element: 'Workflow Prefs button', action: 'open routing, intent, priority, and module preferences' },
  { element: 'Camera button', action: 'capture the More AI window and save it as a PNG', tauriCommands: ['capture_app_window'] },
  { element: 'Tell it what you want bar', action: 'open or submit a natural-language task to the unified agent router' },
  { element: 'Home Screen button', action: 'return to the launch role screen and workspace picker' },
  { element: 'Brain button', action: 'open the Central Brain panel when the current surface supports model-aware orchestration' },
  { element: 'Local Server button', action: 'start or stop the local Ollama server when the current surface uses local models', tauriCommands: ['start_ollama_server', 'stop_ollama_server', 'check_ollama_status'] },
  { element: 'Local Server restart button', action: 'restart the More AI-owned Ollama server to clear stale local model state', tauriCommands: ['restart_ollama_service'] },
  { element: 'About button', action: 'open app identity, version, and creator information' },
  { element: 'Language button', action: 'cycle the app language' },
  { element: 'Manual button', action: 'open the in-app manual' },
  { element: 'Savings meter', action: 'open the savings proof ledger and total savings breakdown' },
  { element: 'Buy Me a Coffee button', action: 'open the support page in the browser' },
  { element: 'GitHub Sponsors button', action: 'open the GitHub Sponsors page in the browser' },
  { element: 'Error banners and request failed cards', action: 'show failures, blocked requests, missing credentials, or unavailable services' },
];

const COMMON_VISIBLE_STATE = [
  'selected tab',
  'open dropdown menu',
  'active modal',
  'disabled buttons',
  'hidden contextual controls',
  'current mode',
  'selected model or active Talk To brain',
  'server status',
  'connection status',
  'COE active or inactive',
  'DugBee selected voice/brain',
  'current language',
  'error banners',
  'request failed cards',
];

const SURFACE_VISIBLE_STATE: Record<string, string[]> = {
  chat: ['selected models', 'selected provider group', 'conversation status', 'token budget meter', 'streaming or completed response state'],
  ide: ['active file', 'cursor line', 'selected text', 'diagnostics', 'terminal output', 'running agent state'],
  ai: ['selected registry sub-tab', 'model enabled state', 'credential hint state', 'connection probe status'],
  music: ['music server status', 'selected genre/style chips', 'lyrics text', 'quality setting', 'generation progress'],
  voice: ['audio device availability', 'selected voice profile', 'recording state', 'TTS speed/mode', 'voice service status'],
  webview: ['current URL', 'page title', 'read-only versus user-control mode', 'pop-out window state', 'web action permission state'],
  p2p: ['connection status', 'signaling state', 'selected shared models', 'microphone state', 'human and agent chat activity'],
  settings: ['selected settings section', 'service running state', 'governance validation state', 'key hint state'],
  metrics: ['CPU/GPU/RAM status', 'queue status', 'model performance status', 'cost and usage totals'],
  agents: ['selected hub card', 'available provider types', 'connection availability', 'credential setup state'],
  briefing: ['briefing freshness', 'pending work count', 'service status chips', 'related surface links'],
  journal: ['selected timeline entry', 'search filter', 'entry save/archive state'],
  webagent: ['current URL', 'agent run state', 'permission state', 'blocked action log'],
};

function uniqueText(values: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const key = normalizeHumanText(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function slug(value: string): string {
  return normalizeHumanText(value).replace(/\s+/g, '-').replace(/^-|-$/g, '') || 'surface';
}

function inferControlKind(element: string): UIElementKind {
  const text = normalizeHumanText(element);
  if (text.includes('navigation') || text.includes('toolbar')) return 'toolbar';
  if (text.includes('button')) return 'button';
  if (text.includes('dropdown') || text.includes('selector')) return 'dropdown';
  if (text.includes('input') || text.includes('field') || text.includes('bar') || text.includes('box')) return 'input';
  if (text.includes('toggle')) return 'toggle';
  if (text.includes('status') || text.includes('meter')) return 'status';
  if (text.includes('chip') || text.includes('pill')) return 'chip';
  if (text.includes('toolbar')) return 'toolbar';
  if (text.includes('sidebar')) return 'sidebar';
  if (text.includes('modal')) return 'modal';
  if (text.includes('panel') || text.includes('window') || text.includes('viewport')) return 'panel';
  if (text.includes('tab')) return 'tab';
  if (text.includes('list') || text.includes('history')) return 'list';
  if (text.includes('editor') || text.includes('timeline') || text.includes('canvas')) return 'editor';
  if (text.includes('upload') || text.includes('drop') || text.includes('zone')) return 'upload';
  if (text.includes('link')) return 'link';
  return 'other';
}

function inferSafety(element: string, action: string): UISafety {
  const text = normalizeHumanText(`${element} ${action}`);
  if (/\b(password|payment|credential secret|private field)\b/.test(text)) return 'blocked';
  if (/\b(delete|archive|revoke|kill|restart|write to disk|save|export|download|upload|connect|start|stop|run|execute|dispatch|approve|generate|create|register|add|open the support page|open the github sponsors page|capture)\b/.test(text)) {
    return 'do_confirm';
  }
  if (/\b(type|draft|edit|write|revise|compose|fill)\b/.test(text)) return 'draft';
  if (/\b(view|browse|read|search|filter|find|select|choose|navigate|show|open|explain|review|watch|see)\b/.test(text)) return 'guide';
  return 'ask';
}

function normalizeControl(tabId: string, control: UIControl): UIControl {
  const aliases = uniqueText([
    control.element,
    control.action,
    ...(control.aliases ?? []),
    ...(CONTROL_ALIASES[`${tabId}:${control.element}`] ?? []),
  ]);
  const kind = control.kind ?? inferControlKind(control.element);
  return {
    ...control,
    kind,
    aliases,
    safety: control.safety ?? inferSafety(control.element, control.action),
    pointTarget: control.pointTarget ?? control.element,
    helpText: control.helpText ?? control.action,
    actionRef: control.actionRef ?? `ui:${tabId}:${slug(control.element)}`,
    componentId: control.componentId ?? `${SURFACE_COMPONENTS[tabId] ?? `${tabId} surface`} / ${control.element}`,
    selectors: control.selectors ?? [],
    stateSignals: uniqueText([...(control.stateSignals ?? []), `${control.element} visible`, `${control.element} enabled or disabled`]),
  };
}

function normalizeTabInfo(tabId: string, info: UITabInfo): UITabInfo {
  const controls = [...info.controls, ...GLOBAL_APP_CHROME_CONTROLS]
    .reduce<UIControl[]>((acc, control) => {
      if (!acc.some(existing => normalizeHumanText(existing.element) === normalizeHumanText(control.element))) {
        acc.push(normalizeControl(tabId, control));
      }
      return acc;
    }, []);
  const byKind = (kind: UIElementKind) => controls.filter(control => control.kind === kind).map(control => control.element);
  return {
    ...info,
    category: info.category ?? navSectionForTab(tabId),
    routeId: info.routeId ?? tabId,
    componentId: info.componentId ?? SURFACE_COMPONENTS[tabId] ?? `${tabId} surface`,
    accessPath: info.accessPath ?? navigationHint(tabId),
    aliases: uniqueText([info.label, info.subtitle, info.description, ...(info.aliases ?? []), ...(TAB_ALIASES[tabId] ?? [])]),
    selectors: info.selectors ?? SURFACE_SELECTOR_CANDIDATES[tabId] ?? [],
    visibleState: uniqueText([...(info.visibleState ?? []), ...COMMON_VISIBLE_STATE, ...(SURFACE_VISIBLE_STATE[tabId] ?? [])]),
    sidebars: uniqueText([...(info.sidebars ?? []), ...byKind('sidebar')]),
    modals: uniqueText([...(info.modals ?? []), ...byKind('modal')]),
    toolbars: uniqueText([...(info.toolbars ?? []), ...byKind('toolbar')]),
    dropdowns: uniqueText([...(info.dropdowns ?? []), ...byKind('dropdown')]),
    statusChips: uniqueText([...(info.statusChips ?? []), ...byKind('status'), ...byKind('chip')]),
    majorPanels: uniqueText([...(info.majorPanels ?? []), ...byKind('panel'), ...byKind('editor'), ...byKind('list')]),
    controls,
  };
}

for (const [tabId, info] of Object.entries(UI_MAP)) {
  UI_MAP[tabId] = normalizeTabInfo(tabId, info);
}

export interface CoeUiMatch {
  tabId: string;
  tabLabel: string;
  sectionLabel: string;
  kind: 'surface' | 'control';
  label: string;
  description: string;
  action?: string;
  safety?: UISafety;
  elementKind?: UIElementKind;
  pointTarget: string;
}

export interface CoeUiNavigationTarget extends CoeUiMatch {
  routeId: string;
  isCurrentSurface: boolean;
}

export interface CoeAwarenessAnswer {
  response: string;
  intent: 'coe_awareness:surface' | 'coe_awareness:actions' | 'coe_awareness:where' | 'coe_awareness:definition';
  pointTarget?: string;
}

interface AppGlossaryDefinition {
  aliases: string[];
  response: string;
  pointTarget?: string;
}

const APP_GLOSSARY_DEFINITIONS: AppGlossaryDefinition[] = [
  {
    aliases: ['brain', 'the brain', 'central brain', 'coe brain'],
    response: 'The Brain is the cross-tab command panel for More AI. It helps COE and DugBee understand the current screen, route tasks, and coordinate model-aware actions across tabs.',
    pointTarget: 'Brain button',
  },
  {
    aliases: ['workflow prefs', 'workflow preferences', 'work flow prefs', 'workflow preps'],
    response: 'Workflow Prefs opens preferences for how guided workflows are routed: intent, priority, and which helper modules are active.',
    pointTarget: 'Workflow Prefs button',
  },
  {
    aliases: ['go live', 'golive', 'go-live', 'live button', 'stream button'],
    response: 'Go Live starts a live RTMP stream to a configured platform such as YouTube or Twitch. Set up streaming details first, then use it when you are ready to broadcast.',
    pointTarget: 'Go Live button',
  },
  {
    aliases: ['record', 'record button', 'recording button', 'rec button'],
    response: 'Record captures the current session as an MP4 screen recording and saves it to a location you choose.',
    pointTarget: 'Record button',
  },
  {
    aliases: ['camera', 'camera icon', 'camera button', 'screenshot button', 'photo icon'],
    response: 'The camera icon takes a PNG screenshot of the More AI window and lets you save it.',
    pointTarget: 'Camera button',
  },
  {
    aliases: ['developer', 'creator', 'who made more ai', 'who built more ai', 'who created more ai', 'doug trier', 'trier os'],
    response: 'More AI by Trier OS is developed by Doug Trier / Trier OS.',
    pointTarget: 'About button',
  },
  {
    aliases: ['more ai repo', 'more ai repository', 'more ai github', 'more ai git hub', 'more ai source code', 'github repo'],
    response: 'The More AI repo is the GitHub repository for this app. Say "take me to the More AI repo" and I will open it in AI WebView.',
    pointTarget: 'GitHub Sponsors button',
  },
];

function normalizeHumanText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tabAliases(id: string, info: UITabInfo): string[] {
  return [info.label, info.subtitle, info.description, ...(info.aliases ?? []), ...(TAB_ALIASES[id] ?? [])];
}

function controlAliases(tabId: string, control: UIControl): string[] {
  return [control.element, control.action, ...(control.aliases ?? []), ...(CONTROL_ALIASES[`${tabId}:${control.element}`] ?? [])];
}

function getInfo(tabId?: string | null): UITabInfo {
  return (tabId && UI_MAP[tabId]) ? UI_MAP[tabId] : UI_MAP.chat;
}

function navSectionForTab(tabId: string): string {
  const section = NAV_SECTIONS.find(sec => sec.tabs.includes(tabId));
  if (!section) return 'Hidden / Advanced Surface';
  return section.label.replace(/\s*\((standalone tab|dropdown menu)\)/i, '');
}

function navigationHint(tabId: string): string {
  const section = NAV_SECTIONS.find(sec => sec.tabs.includes(tabId));
  const info = UI_MAP[tabId];
  if (!section || !info) return 'It is available from an advanced or contextual surface.';
  if (section.standalone) return `Use the top navigation item labeled ${info.label}.`;
  if (section.accessHint) return section.accessHint;
  return `Open ${navSectionForTab(tabId)}, then choose ${info.label}.`;
}

function shortDescription(text: string): string {
  return text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/)[0] ?? text;
}

function scoreCandidate(query: string, phrases: string[]): number {
  const q = normalizeHumanText(query);
  if (!q) return 0;
  let best = 0;
  const qWords = new Set(q.split(' ').filter(Boolean));
  for (const phrase of phrases) {
    const p = normalizeHumanText(phrase);
    if (!p) continue;
    if (q === p) best = Math.max(best, 100);
    if (q.includes(p) || p.includes(q)) best = Math.max(best, Math.min(95, 55 + Math.min(p.length, q.length)));
    const pWords = p.split(' ').filter(Boolean);
    const overlap = pWords.filter(word => qWords.has(word)).length;
    if (overlap > 0) best = Math.max(best, overlap * 12 + (overlap === pWords.length ? 20 : 0));
  }
  return best;
}

export function describeCurrentHumanSurface(currentTab?: string | null): string {
  const info = getInfo(currentTab);
  const state = info.visibleState?.slice(0, 6).join(', ');
  return `You are looking at ${info.label}, ${info.subtitle}. ${info.description}${state ? ` I should pay attention to: ${state}.` : ''}`;
}

export function describeCurrentHumanActions(currentTab?: string | null): string {
  const info = getInfo(currentTab);
  const controls = info.controls.slice(0, 9).map(control => {
    const safety = control.safety === 'do_confirm' ? 'confirmation required' : control.safety;
    return `${control.element}: ${control.helpText ?? control.action}${safety ? ` (${safety})` : ''}`;
  });
  return `On ${info.label}, you can use: ${controls.join(' | ')}`;
}

export function resolveHumanUiReference(query: string, currentTab?: string | null): CoeUiMatch | null {
  const active = getInfo(currentTab);
  const candidates: Array<CoeUiMatch & { score: number; activeBoost: number }> = [];

  for (const [tabId, info] of Object.entries(UI_MAP)) {
    const surfaceScore = scoreCandidate(query, tabAliases(tabId, info));
    if (surfaceScore > 0) {
      candidates.push({
        tabId,
        tabLabel: info.label,
        sectionLabel: navSectionForTab(tabId),
        kind: 'surface',
        label: info.label,
        description: shortDescription(info.description),
        pointTarget: info.label,
        score: surfaceScore,
        activeBoost: tabId === active.id ? 15 : 0,
      });
    }

    for (const control of info.controls) {
      const controlScore = scoreCandidate(query, controlAliases(tabId, control));
      if (controlScore > 0) {
        candidates.push({
          tabId,
          tabLabel: info.label,
          sectionLabel: navSectionForTab(tabId),
          kind: 'control',
          label: control.element,
          description: shortDescription(info.description),
          action: control.action,
          safety: control.safety,
          elementKind: control.kind,
          pointTarget: control.pointTarget ?? control.element,
          score: controlScore,
          activeBoost: tabId === active.id ? 20 : 0,
        });
      }
    }
  }

  candidates.sort((a, b) => (b.score + b.activeBoost) - (a.score + a.activeBoost));
  const best = candidates[0];
  if (!best || best.score + best.activeBoost < 24) return null;
  const { score: _score, activeBoost: _activeBoost, ...match } = best;
  return match;
}

function stripNavigationTargetSuffix(target: string): string {
  return normalizeHumanText(target)
    .replace(/\b(?:tab|page|section|workspace|studio|panel|screen|surface|area|button|icon|control|now|please)\b$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractNavigationTarget(input: string): { target: string; commandLike: boolean } | null {
  const normalized = normalizeHumanText(input)
    .replace(/^(?:ok|okay|hey|hi|hello)\s+(?:dug\s*bee|dugbee|dub\s*bee|dubbee|coe|c\s*o\s*e)\s+/, '')
    .trim();
  if (!normalized) return null;

  const patterns = [
    /^(?:i\s+)?(?:want|wanna|need)\s+(?:you\s+)?(?:to\s+)?(?:take|bring|send|move|switch|navigate|go|jump|open|show)\s+(?:me\s+|us\s+)?(?:over\s+)?(?:to\s+|into\s+|over\s+to\s+)?(?:the\s+)?(.+)$/,
    /^i\s+would\s+like\s+(?:you\s+)?to\s+(?:take|bring|send|move|switch|navigate|go|jump|open|show)\s+(?:me\s+|us\s+)?(?:to\s+|into\s+)?(?:the\s+)?(.+)$/,
    /^(?:take|bring|send|move|switch|navigate|go|jump|open|show)\s+(?:me\s+|us\s+)?(?:over\s+)?(?:to\s+|into\s+|over\s+to\s+)?(?:the\s+)?(.+)$/,
  ];

  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (match?.[1]) {
      const target = stripNavigationTargetSuffix(match[1]);
      return target ? { target, commandLike: true } : null;
    }
  }

  return { target: stripNavigationTargetSuffix(normalized), commandLike: false };
}

export function resolveHumanUiNavigationTarget(input: string, currentTab?: string | null): CoeUiNavigationTarget | null {
  const extracted = extractNavigationTarget(input);
  if (!extracted?.target) return null;

  const normalizedInput = normalizeHumanText(input);
  if (!extracted.commandLike && isDefinitionQuestion(normalizedInput)) return null;

  const match = resolveHumanUiReference(extracted.target, currentTab);
  if (!match) return null;
  if (!extracted.commandLike && match.kind !== 'surface') return null;

  const surface = getInfo(match.tabId);
  return {
    ...match,
    routeId: surface.routeId ?? match.tabId,
    isCurrentSurface: surface.id === getInfo(currentTab).id,
  };
}

function extractWhereTarget(input: string): string | null {
  const normalized = normalizeHumanText(input);
  const patterns = [
    /^where is (.+)$/,
    /^where s (.+)$/,
    /^where do i find (.+)$/,
    /^where can i find (.+)$/,
    /^find (?:the )?(.+)$/,
    /^show me (?:the )?(.+)$/,
    /^point to (?:the )?(.+)$/,
    /^what button (?:do i use )?(?:to )?(.+)$/,
    /^how do i get to (.+)$/,
  ];
  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function isDefinitionQuestion(normalized: string): boolean {
  return /^(?:what|who|tell me|explain|describe|help me understand)\b/.test(normalized)
    || /\b(?:what is|what s|what does|what do|what doe|what it|who is|who made|who built|who created|tell me about|explain)\b/.test(normalized);
}

function resolveAppGlossaryDefinition(input: string): AppGlossaryDefinition | null {
  const normalized = normalizeHumanText(input);
  if (!normalized || !isDefinitionQuestion(normalized)) return null;

  let best: (AppGlossaryDefinition & { score: number }) | null = null;
  for (const definition of APP_GLOSSARY_DEFINITIONS) {
    const score = scoreCandidate(normalized, definition.aliases);
    if (score > (best?.score ?? 0)) {
      best = { ...definition, score };
    }
  }

  if (!best || best.score < 36) return null;
  const { score: _score, ...definition } = best;
  return definition;
}

export function answerCoeAppAwarenessQuestion(input: string, currentTab?: string | null): CoeAwarenessAnswer | null {
  const normalized = normalizeHumanText(input);

  if ([
    'what am i looking at',
    'what screen is this',
    'where am i in the app',
    'what page am i on',
    'what tab am i on',
    'explain this screen',
  ].some(phrase => normalized.includes(phrase))) {
    return {
      response: describeCurrentHumanSurface(currentTab),
      intent: 'coe_awareness:surface',
    };
  }

  if ([
    'what can i do here',
    'what can i do on this screen',
    'what does this screen do',
    'what are my options here',
    'help me use this screen',
  ].some(phrase => normalized.includes(phrase))) {
    return {
      response: describeCurrentHumanActions(currentTab),
      intent: 'coe_awareness:actions',
    };
  }

  const definition = resolveAppGlossaryDefinition(input);
  if (definition) {
    return {
      response: definition.response,
      intent: 'coe_awareness:definition',
      pointTarget: definition.pointTarget,
    };
  }

  const target = extractWhereTarget(input);
  if (target) {
    const match = resolveHumanUiReference(target, currentTab);
    if (!match) return null;
    if (match.tabId === getInfo(currentTab).id) {
      const action = match.action ? ` It lets you ${match.action}.` : '';
      const safety = match.safety === 'do_confirm' ? ' I need confirmation before using it for you.' : '';
      return {
        response: `${match.label} is on this ${match.tabLabel} screen.${action}${safety}`,
        intent: 'coe_awareness:where',
        pointTarget: match.pointTarget,
      };
    }
    const action = match.action ? ` It lets you ${match.action}.` : ` ${match.description}`;
    const safety = match.safety === 'do_confirm' ? ' I need confirmation before using it for you.' : '';
    return {
      response: `${match.label} is in ${match.tabLabel}. ${navigationHint(match.tabId)}${action}${safety}`,
      intent: 'coe_awareness:where',
      pointTarget: match.tabLabel,
    };
  }

  return null;
}

/**
 * Returns a full navigation reference for all tabs grouped by top-nav section.
 * Include this in any AI system prompt so the agent can route users to any feature.
 */
export function buildFullNavGuide(): string {
  const sections = NAV_SECTIONS.map(sec => {
    const lines = sec.tabs
      .map(id => {
        const t = UI_MAP[id];
        if (!t) return null;
        return `  • ${t.label} — ${t.subtitle}: ${t.description.split('.')[0]}`;
      })
      .filter(Boolean)
      .join('\n');
    return `${sec.label}:\n${lines}`;
  }).join('\n\n');

  return `
FULL APP NAVIGATION — More AI by Trier OS
Navigation: top bar. Standalone tabs are always visible. BUILD, CREATE, and PLATFORM open dropdown menus.
Use human-facing names in replies. Internal route names and component names are implementation details and should not be shown to the user.
To navigate to any tab, click its human label in the top navigation bar or choose its dropdown item.
${sections}
`;
}

// ── Creator identity ───────────────────────────────────────────────────────────

export const CREATOR_IDENTITY = `
## About the Creator
- **Name:** Doug Trier
- **Company:** Trier OS
- **App:** More AI by Trier OS
- **GitHub:** https://github.com/DougTrier
- **Mission:** Build the most capable local-first AI platform for individuals and small teams.
- **Philosophy:** "We do everything together." — Human and AI as one organism.
- **Support:** Buy Me a Coffee button in the app header, or GitHub Sponsors link in the header.
- The app is free. Revenue supports continued development.
`;

/**
 * For agents that are not tied to a specific tab (Orchestra, Swarm, Brain, etc.).
 * Returns app identity + full navigation guide.
 * agentRole: short role name e.g. "Researcher", "Conductor", "Central Brain"
 * agentContext: one sentence about what this agent is doing
 */
export function buildAgentSpatialContext(agentRole: string, agentContext: string): string {
  return `
=== APPLICATION CONTEXT ===
You are the ${agentRole} agent running inside MORE AI BY TRIER OS — a local-first AI desktop application built with Tauri (Rust) and React, created by Doug Trier. You are NOT on Claude.ai — you are embedded in a named desktop application called "More AI by Trier OS".
Your current task: ${agentContext}
If a user asks what application you are in, the answer is "More AI by Trier OS".
Identity boundary: you are the ${agentRole} agent running inside the app, not the app itself. If asked who you are, identify as the selected model, provider, participant, or agent role when known. Do not claim "I am More AI."
${CREATOR_IDENTITY}
${buildFullNavGuide()}=== END APPLICATION CONTEXT ===
`;
}

/**
 * Generate the UI awareness block to inject into an AI system prompt.
 * Returns a compact string showing the current tab, its controls,
 * and the full navigation guide for every other tab.
 */
export function buildUIAwarenessBlock(currentTab: string): string {
  const info = UI_MAP[currentTab];
  if (!info) return buildAgentSpatialContext('AI Assistant', 'assisting the user');

  const controlLines = info.controls
    .map(c => `  • ${c.element} [${c.kind ?? 'other'}; safety=${c.safety ?? 'ask'}; target=${c.pointTarget ?? c.element}]: ${c.helpText ?? c.action}`)
    .join('\n');
  const stateLines = (info.visibleState ?? [])
    .map(s => `  • ${s}`)
    .join('\n');
  const selectorLines = (info.selectors ?? [])
    .map(s => `  • ${s}`)
    .join('\n');

  return `

=== APPLICATION CONTEXT ===
You are an AI agent embedded inside MORE AI BY TRIER OS — a local-first AI desktop application built with Tauri (Rust) and React, created by Doug Trier. You are NOT running on Claude.ai or through a raw API. The application is named "More AI by Trier OS" and is installed on the user's computer.
If asked what application you are in, the answer is "More AI by Trier OS".
Identity boundary: you are the selected AI model or agent running inside the app, not the app itself. If asked who you are, identify as the selected model, provider, participant, or role when known. Do not claim "I am More AI."
${CREATOR_IDENTITY}
CURRENT LOCATION: ${info.label} — ${info.subtitle}
PURPOSE: ${info.description}
HUMAN ACCESS PATH: ${info.accessPath ?? navigationHint(currentTab)}
INTERNAL ROUTING METADATA (implementation detail; do not show these names to the user): route=${info.routeId ?? currentTab}; component=${info.componentId ?? 'unknown'}.
${selectorLines ? `SURFACE SELECTOR CANDIDATES:\n${selectorLines}` : ''}
VISIBLE STATE TO WATCH:
${stateLines}

CONTROLS AVAILABLE IN THIS TAB:
${controlLines}
${buildFullNavGuide()}=== END APPLICATION CONTEXT ===
`;
}
