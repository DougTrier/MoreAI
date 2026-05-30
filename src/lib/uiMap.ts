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

export interface UIControl {
  element: string;
  action: string;
}

export interface UITabInfo {
  id: string;
  label: string;
  subtitle: string;
  description: string;
  controls: UIControl[];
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
    label: 'Clone a Voice',
    subtitle: 'Voice Studio',
    description: 'Clone any voice from a short audio sample, generate speech, and apply real-time voice conversion.',
    controls: [
      { element: 'Voice sample upload', action: 'upload 10–30 seconds of clean audio for voice cloning' },
      { element: 'TTS input', action: 'type text to convert to speech in the cloned voice' },
      { element: 'Generate Speech button', action: 'synthesize speech using the cloned voice model' },
      { element: 'Real-Time Voice Changer', action: 'apply a voice profile to live microphone input' },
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
    description: 'AI models compete in games (Blackjack, Wordle, Battleship, Chess, Monopoly, Connect Four, Scrabble) to earn Role Badges and calibration scores. Supports Agent vs Agent, Human vs Agent, and Human vs Human match types.',
    controls: [
      { element: 'Arena sub-tab', action: 'overview of active matches and system health' },
      { element: 'Games sub-tab', action: 'browse and launch available games for calibration matches' },
      { element: 'Agents sub-tab', action: 'view and manage calibrated agent profiles and capability scores' },
      { element: 'Matches sub-tab', action: 'history of all completed and in-progress agent matches' },
      { element: 'Analytics sub-tab', action: 'drift curves and performance trends across calibration runs' },
      { element: 'Leaderboard sub-tab', action: 'ranked agents by calibration score and match performance' },
      { element: 'Settings sub-tab', action: 'configure match rules and agent assignment' },
      { element: 'PLAY button', action: 'start a match using this game to calibrate the selected agent' },
    ],
  },
  webview: {
    id: 'webview',
    label: 'AI WebView',
    subtitle: 'Shared Operational Browser',
    description: 'A real WebView2 browser embedded in the app where you and the AI co-navigate. Supports Read Only mode (AI observes) and You Are In Control mode (you drive, AI assists). The AI can observe page content and take navigation actions.',
    controls: [
      { element: 'Back / Forward buttons', action: 'navigate browser history' },
      { element: 'Refresh button', action: 'reload the current page' },
      { element: 'URL / search bar', action: 'enter a URL or search phrase — the AI can also navigate here' },
      { element: 'READ ONLY toggle', action: 'set the AI to observe mode — it can read the page but not click or navigate' },
      { element: 'You are in control toggle', action: 'you drive navigation; the AI observes and assists' },
      { element: 'Open in Pop-out', action: 'open this page in a separate floating window beside the main app' },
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
};

// ── Navigation guide ───────────────────────────────────────────────────────────
// Reflects the actual top navigation bar structure of the app:
//   Standalone top-level tabs: CHAT · AI COLOSSEUM · AI WEBVIEW · COLLABORATE
//   Dropdown menus: BUILD ▾  CREATE ▾  PLATFORM ▾

const NAV_SECTIONS: Array<{ label: string; standalone?: boolean; tabs: string[] }> = [
  { label: 'CHAT (standalone tab)',        standalone: true,  tabs: ['chat'] },
  { label: 'BUILD (dropdown menu)',        standalone: false, tabs: ['ide', 'skills', 'orchestra', 'swarm', 'scheduler', 'multiapp', 'folderwatchers', 'playbooks'] },
  { label: 'AI COLOSSEUM (standalone tab)', standalone: true, tabs: ['colosseum'] },
  { label: 'AI WEBVIEW (standalone tab)',   standalone: true, tabs: ['webview'] },
  { label: 'COLLABORATE (standalone tab)',  standalone: true, tabs: ['p2p'] },
  { label: 'CREATE (dropdown menu)',        standalone: false, tabs: ['music', 'voice', 'editor', 'doccreator', 'growth', 'docextractor'] },
  { label: 'PLATFORM (dropdown menu)',      standalone: false, tabs: ['agents', 'catalog', 'settings', 'emailrep', 'manual'] },
];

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
        return `  • ${t.label} (tab id: ${t.id}) — ${t.description.split('.')[0]}`;
      })
      .filter(Boolean)
      .join('\n');
    return `${sec.label}:\n${lines}`;
  }).join('\n\n');

  return `
FULL APP NAVIGATION — More AI by Trier OS
Navigation: top bar. Standalone tabs are always visible. BUILD, CREATE, and PLATFORM open dropdown menus.
To navigate to any tab, click its name in the top navigation bar (or a dropdown item if it's inside BUILD/CREATE/PLATFORM).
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
    .map(c => `  • ${c.element}: ${c.action}`)
    .join('\n');

  return `

=== APPLICATION CONTEXT ===
You are an AI agent embedded inside MORE AI BY TRIER OS — a local-first AI desktop application built with Tauri (Rust) and React, created by Doug Trier. You are NOT running on Claude.ai or through a raw API. The application is named "More AI by Trier OS" and is installed on the user's computer.
If asked what application you are in, the answer is "More AI by Trier OS".
${CREATOR_IDENTITY}
CURRENT LOCATION: ${info.label} tab (${info.id}) — ${info.subtitle}
PURPOSE: ${info.description}

CONTROLS AVAILABLE IN THIS TAB:
${controlLines}
${buildFullNavGuide()}=== END APPLICATION CONTEXT ===
`;
}

