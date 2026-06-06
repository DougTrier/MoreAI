// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// BeeStrip.tsx — The Bee Bot Phase B1 (user-resizable edition)
// =============================================================
// Resizable in two axes:
//   • Height  — drag handle at the bottom of the strip (min 88 / max 220 px)
//   • Controls width — drag handle on the left edge of the controls panel
//                      (min 160 / max 460 px)
// Both dimensions persist to localStorage.
//
// The bee is position:absolute and roams the FULL strip width up to the
// controls panel's left edge (hard boundary measured live from controlsRef).
// Spring physics + sinusoidal wander keep motion organic and dreamy.
//
// TTS priority:
//   1. Microsoft Edge Neural TTS via bee_server.py on port 7874 (premium, ~200ms)
//   2. Piper TTS via bee_server.py on port 7874 (offline neural fallback)
//   3. Web Speech API (browser fallback if server unreachable)
//
// NOTE: tauri.conf.json must have http://127.0.0.1:* in connect-src and
//       blob: in media-src or the fetch silently fails and falls to Web Speech.

import { useState, useRef, useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';
import theBeeImg from '../assets/TheBeeBot.png';
import VoiceControlCenter from './VoiceControlCenter';
import { coeLocate, extractPointDirectives } from '../lib/coeLocate';
import { beeTtsAuthHeaders, beeTtsJsonHeaders } from '../lib/beeTtsAuth';
import beeVoiceContract from '../lib/beeVoiceContract.json';
import './BeeStrip.css';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type BeeState =
  | 'idle'
  | 'thinking'
  | 'speaking'
  | 'alert'
  | 'happy'
  | 'muted'
  | 'listening';

interface BeeResponse {
  response: string;
  source: string;
  intent: string | null;
  confidence: number;
  template_id: string | null;
  emoji: string | null;
  navigate_to: string | null;
}

/** One voice exchange with a brain — displayed in the inline chat log */
interface VoiceExchange {
  id: string;
  userText: string;
  answer: string;
  brainName: string;
  brainIcon: string;
  ts: number;
}

interface HistoryRow {
  id: number;
  session_id: string;
  turn: string;
  input_text: string;
  response_text: string;
  response_source: string;
  intent: string | null;
  created_at: string;
}

interface PiperVoiceEntry {
  voice_id: string;
  name: string;
  lang: string;
  gender: string;
  quality: string;
  size_mb: number;
  description: string;
  downloaded: boolean;
  active: boolean;
  download_status: 'idle' | 'downloading' | 'done' | 'error';
  download_progress: number | null;
  download_error: string | null;
}

interface EdgeVoiceEntry {
  id: string;
  name: string;
  lang: string;
  gender: string;
  style: string;
  active: boolean;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BEE_SIZE = 80;   // px — bee image width/height (fixed)
const HOME_X   = 12;   // px — bee starting X

const STRIP_H_MIN     = 88;
const STRIP_H_MAX     = 220;
const STRIP_H_DEFAULT = 100;

const CTRL_W_MIN     = 300;   // wide enough for input + all buttons
const CTRL_W_MAX     = 600;   // can expand far left for comfort
const CTRL_W_DEFAULT = 420;   // comfortable starting width

// ── Routing phrase → brain ID map ─────────────────────────────────────────────
// Supports single-word AND multi-word model names so every natural way a user
// might say a model name is covered: "OK Chat GPT", "Hey Open AI", "OK Deep Seek"
// etc.  Keys are the normalized (lowercase, spaces preserved) model phrase.
// The routing-phrase regex captures up to 3 words so all spaced variants work.
const WAKE_WORD_BRAIN_IDS: Record<string, string> = {
  // ── DugBee built-in ──────────────────────────────────────────────────
  'dugbee':           'dugbee_local',

  // ── BitNet (local) ───────────────────────────────────────────────────
  'bitnet':           'bitnet',
  'bit net':          'bitnet',

  // ── Anthropic / Claude ───────────────────────────────────────────────
  'claude':           'anthropic_api',
  'anthropic':        'anthropic_api',

  // ── OpenAI / ChatGPT ─────────────────────────────────────────────────
  'chatgpt':          'openai_api',
  'chat gpt':         'openai_api',
  'gpt':              'openai_api',
  'gpt 4':            'openai_api',
  'gpt4':             'openai_api',
  'gpt 4o':           'openai_api',
  'gpt4o':            'openai_api',
  'openai':           'openai_api',
  'open ai':          'openai_api',

  // ── Google / Gemini ──────────────────────────────────────────────────
  'gemini':           'google_api',
  'google':           'google_api',
  'google gemini':    'google_api',
  'google ai':        'google_api',

  // ── DeepSeek ─────────────────────────────────────────────────────────
  'deepseek':         'deepseek_api',
  'deep seek':        'deepseek_api',

  // ── Groq ─────────────────────────────────────────────────────────────
  'groq':             'groq_api',

  // ── Mistral ──────────────────────────────────────────────────────────
  'mistral':          'mistral_api',
  'mistral ai':       'mistral_api',

  // ── xAI / Grok ───────────────────────────────────────────────────────
  'grok':             'xai_api',
  'xai':              'xai_api',
  'x ai':             'xai_api',

  // ── OpenRouter ───────────────────────────────────────────────────────
  'openrouter':       'openrouter_api',
  'open router':      'openrouter_api',

  // ── Ollama / local models ─────────────────────────────────────────────
  'ollama':           'ollama_default',
  'llama':            'ollama_default',
  'local':            'ollama_default',
  'local model':      'ollama_default',
  'local ai':         'ollama_default',

  // ── CLI / Desktop bridges ─────────────────────────────────────────────
  'antigravity':      'antigravity',
  'anti gravity':     'antigravity',
};

/** Build the serde-tagged BrainType argument for a routing-phrase brain ID. */
function brainArgForWakeWordId(id: string): Record<string, unknown> | null {
  switch (id) {
    case 'dugbee_local':   return { type: 'none' };
    case 'bitnet':         return { type: 'bit_net',     model: 'bitnet' };
    case 'anthropic_api':  return { type: 'anthropic',   model: 'claude-sonnet-4-6' };
    case 'openai_api':     return { type: 'open_a_i',    model: 'gpt-4o' };
    case 'google_api':     return { type: 'google',      model: 'gemini-2.5-pro' };
    case 'deepseek_api':   return { type: 'deep_seek',   model: 'deepseek-chat' };
    case 'groq_api':       return { type: 'groq',        model: 'llama-3.3-70b-versatile' };
    case 'mistral_api':    return { type: 'mistral',     model: 'mistral-large-latest' };
    case 'xai_api':        return { type: 'xai',         model: 'grok-3' };
    case 'openrouter_api': return { type: 'open_router', model: 'auto' };
    case 'antigravity':    return { type: 'desktop_bridge', app: 'antigravity' };
    default:
      if (id.startsWith('ollama_')) return { type: 'ollama', model: id.slice(7).replace(/_/g, ':') };
      return null;
  }
}

function stripDugBeeAddress(text: string): string {
  const cleaned = text
    .trim()
    .replace(/^(?:hey|hi|hello|ok|okay)\s+(?:dug\s*bee|dugbee|duck\s*bee|duckbee)[\s,;:.-]+/i, '')
    .replace(/^(?:dug\s*bee|dugbee|duck\s*bee|duckbee)[\s,;:.-]+/i, '')
    .trim();
  return cleaned || text.trim();
}

// Bee flight physics — slow horizontal drift with gentle vertical sine float
const BEE_DRIFT_SPEED  = 0.50;  // px/frame horizontal (≈ 30 px/s at 60 fps)
const BEE_DRIFT_VAR    = 0.18;  // speed breathing amplitude (slight speed-up/slow-down)
const BEE_DRIFT_PERIOD = 5200;  // ms — period for speed breathing cycle
const FLOAT_FRACTION   = 0.05;  // ±5% of strip height vertical float
const FLOAT_FREQ       = 0.007; // rad/frame for sine float (≈ one wave per ~900 frames / 15 s)
// Attention mode — spring back to a steady hover
const ATTN_SPRING      = 0.007;
const ATTN_DAMPING     = 0.82;
const ATTN_HOVER_AMP   = 0.10;  // tiny hover buzz amplitude when holding position

// Human-readable labels for navigation routes (matches bee_templates navigate_to values)
const NAV_LABELS: Record<string, string> = {
  'chat':            'Chat',
  'ide':             'IDE',
  'swarm':           'Swarm Mode',
  'colosseum':       'AI Colosseum',
  'collaborate':     'Collaborate',
  'webview':         'AI WebView',
  'music':           'Music Studio',
  'voice':           'Voice Studio',
  'settings':        'Settings',
  'agents':          'Agents LLM/API',
  'catalog':         'Model Catalog',
  'scheduler':       'Scheduler',
  'metrics':         'Metrics',
  'skills':          'Skill Builder',
  'translation':     'Translation',
  'browser':         'AI Web Agent',
  'doc-extractor':   'Document Extractor',
  'docextractor':    'Doc Extractor',
  'manual':          'Manual',
  'orchestra':       'Orchestra Mode',
  'execution-intel': 'Execution Intelligence',
  'multiapp':        'Multi-App Pipeline',
  'folderwatchers':  'Folder Watchers',
  'playbooks':       'Playbooks',
  'emailrep':        'Email Reputation',
  'editor':          'Video Editor',
  'doccreator':      'Doc Creator',
  'piceditor':       'Picture Editor',
  'briefing':        "Today's Brief",
  'journal':         'Journal',
};

// COE-1: Per-tab greeting messages spoken by DugBee when the user switches tabs
const TAB_GREETINGS: Record<string, string> = {
  'chat':      "Back in Chat — want to continue where we left off, or start something new?",
  'ide':       "Write Code tab — want me to pick up where the agent left off?",
  'music':     "Music Studio — what are we making?",
  'webview':   "AI Web — want to research something together?",
  'p2p':       "Collaborate tab — joining a session or starting one?",
  'colosseum': "Colosseum — running a match or just watching?",
  'settings':  "Platform settings — need help with something specific?",
  'voice':     "Voice Studio — what would you like to create?",
  'skills':    "Skill Builder — working on something new?",
  'swarm':     "Swarm Mode — ready to run a parallel task?",
  'orchestra': "Orchestra Mode — setting up a pipeline?",
  'briefing':  "Today's Brief is ready — want me to read it to you?",
};

// Maps Bee route keys → App.tsx TabId values (fire 'navigate:tab' to switch)
const ROUTE_TO_TAB: Record<string, string> = {
  'chat':            'chat',
  'ide':             'ide',
  'swarm':           'swarm',
  'colosseum':       'colosseum',
  'collaborate':     'p2p',
  'webview':         'webview',
  'music':           'music',
  'voice':           'voice',
  'settings':        'settings',
  'agents':          'agents',
  'catalog':         'catalog',
  'scheduler':       'scheduler',
  'metrics':         'metrics',
  'skills':          'skills',
  'translation':     'translation',
  'browser':         'webagent',
  'doc-extractor':   'docextractor',
  'docextractor':    'docextractor',
  'manual':          'manual',
  'orchestra':       'orchestra',
  'execution-intel': 'execution',
  'multiapp':        'multiapp',
  'folderwatchers':  'folderwatchers',
  'playbooks':       'playbooks',
  'emailrep':        'emailrep',
  'editor':          'editor',
  'doccreator':      'doccreator',
  'piceditor':       'piceditor',
  'briefing':        'briefing',
  'journal':         'journal',
};

/**
 * Quick-nav shortcut table — maps lowercase abbreviations/aliases to route keys.
 * These fire BEFORE the template engine so short inputs like "IDE" or "colosseum"
 * navigate immediately. Matched against the normalized input.
 * NOTE: Keep entries longer/more specific first to prefer precise matches.
 */
const QUICK_NAV: Array<{ words: string[]; route: string }> = [
  // IDE / Code Editor
  { words: ['take me to ide', 'go to ide', 'open ide', 'open the ide', 'navigate to ide', 'talk to ide',
            'ide tab', 'ide please', 'ide page', 'code editor', 'write code', 'coding', 'code workspace',
            'open code', 'go code', 'ide'], route: 'ide' },
  // Chat
  { words: ['take me to chat', 'go to chat', 'open chat', 'chat tab', 'chat page', 'chat please',
            'back to chat', 'go back to chat', 'multi-model chat', 'chat'], route: 'chat' },
  // Colosseum / Games
  { words: ['take me to colosseum', 'go to colosseum', 'open colosseum', 'ai colosseum', 'game arena',
            'colosseum tab', 'colosseum please', 'games', 'game tab', 'arena', 'colosseum'], route: 'colosseum' },
  // Music
  { words: ['take me to music', 'go to music', 'open music', 'music studio', 'music tab',
            'music please', 'music generation', 'make music', 'music'], route: 'music' },
  // Voice
  { words: ['take me to voice', 'go to voice', 'open voice', 'voice studio', 'voice tab',
            'voice please', 'voice clone', 'voice changer', 'tts', 'voice'], route: 'voice' },
  // Swarm
  { words: ['take me to swarm', 'go to swarm', 'open swarm', 'swarm mode', 'swarm tab',
            'swarm please', 'swarm'], route: 'swarm' },
  // Orchestra
  { words: ['take me to orchestra', 'go to orchestra', 'open orchestra', 'orchestra mode',
            'orchestra tab', 'orchestra please', 'orchestra'], route: 'orchestra' },
  // Settings
  { words: ['take me to settings', 'go to settings', 'open settings', 'settings tab',
            'settings please', 'preferences', 'settings'], route: 'settings' },
  // Collaborate / P2P
  { words: ['take me to collaborate', 'go to collaborate', 'open collaborate', 'p2p', 'collaborate tab',
            'peer to peer', 'p2p bridge', 'collaborate'], route: 'collaborate' },
  // Metrics
  { words: ['take me to metrics', 'go to metrics', 'open metrics', 'metrics tab',
            'metrics please', 'usage stats', 'metrics'], route: 'metrics' },
  // Skills
  { words: ['take me to skills', 'go to skills', 'open skills', 'skill builder', 'skills tab',
            'skills please', 'skills'], route: 'skills' },
  // Translation
  { words: ['take me to translation', 'go to translation', 'open translation', 'translation tab',
            'translation please', 'translate', 'translation'], route: 'translation' },
  // Manual
  { words: ['take me to manual', 'go to manual', 'open manual', 'manual tab', 'help', 'manual'], route: 'manual' },
  // AI WebView (top-nav standalone tab — the real WebView2 browser)
  { words: ['take me to ai webview', 'go to ai webview', 'open ai webview', 'ai webview',
            'take me to webview', 'go to webview', 'open webview', 'webview tab',
            'shared browser', 'co-navigate', 'web view tab', 'ai web view', 'webview'], route: 'webview' },
  // AI Web Agent / Browser (older workspace — kept for backward compat)
  { words: ['take me to browser', 'go to browser', 'open browser', 'web agent',
            'browser tab', 'web browser', 'ai web agent', 'browser'], route: 'browser' },
  // Execution Intelligence
  { words: ['take me to intelligence', 'go to intelligence', 'open intelligence', 'execution intel',
            'intelligence tab', 'intelligence'], route: 'execution-intel' },
  // Scheduler
  { words: ['take me to scheduler', 'go to scheduler', 'open scheduler', 'scheduler tab',
            'scheduled runs', 'cron', 'scheduler'], route: 'scheduler' },
  // Multi-App Pipeline
  { words: ['take me to multi-app', 'go to multi-app', 'open multi-app', 'multi app pipeline',
            'pipeline engine', 'multiapp tab', 'multi-app', 'multiapp'], route: 'multiapp' },
  // Folder Watchers
  { words: ['take me to folder watchers', 'go to folder watchers', 'open folder watchers',
            'folder watcher', 'folder watchers', 'watchers tab', 'file watcher', 'folder watcher tab'], route: 'folderwatchers' },
  // Playbooks
  { words: ['take me to playbooks', 'go to playbooks', 'open playbooks', 'playbooks tab',
            'yaml contracts', 'smart contracts', 'playbook', 'playbooks'], route: 'playbooks' },
  // Agents LLM/API (Connections hub)
  { words: ['take me to agents', 'go to agents', 'open agents', 'agents tab', 'llm settings',
            'api providers', 'provider settings', 'agent connections', 'agents hub', 'agents'], route: 'agents' },
  // Catalog
  { words: ['take me to catalog', 'go to catalog', 'open catalog', 'catalog tab',
            'model catalog', 'model index', 'catalog'], route: 'catalog' },
  // Email Reputation / DMARC
  { words: ['take me to email reputation', 'go to email reputation', 'open email reputation',
            'dmarc', 'dmarc monitor', 'email reputation', 'email health', 'emailrep'], route: 'emailrep' },
  // Doc Extractor
  { words: ['take me to doc extractor', 'go to doc extractor', 'open doc extractor',
            'document extractor', 'doc extraction', 'extract documents', 'doc extractor'], route: 'docextractor' },
  // Video Editor
  { words: ['take me to video editor', 'go to video editor', 'open video editor', 'video editor',
            'session editor', 'session polish', 'edit video', 'video tab', 'editor tab', 'editor'], route: 'editor' },
  // Picture Editor
  { words: ['take me to picture editor', 'go to picture editor', 'open picture editor',
            'picture editor', 'image editor', 'image studio', 'edit an image', 'edit a photo',
            'crop an image', 'resize a photo', 'photo editor', 'piceditor'], route: 'piceditor' },
  // Doc Creator / Schematic Creator
  { words: ['take me to doc creator', 'go to doc creator', 'open doc creator', 'doc creator',
            'document creator', 'create a document', 'create document', 'make a resume', 'make a schematic',
            'schematic creator', 'doc schematic', 'document studio', 'doccreator'], route: 'doccreator' },
  // Today's Brief / Briefing (CAT-2-004)
  { words: ['take me to briefing', 'go to briefing', 'open briefing', 'today\'s brief',
            'daily brief', 'morning brief', 'activity summary', 'briefing'], route: 'briefing' },
  // Journal / Thinking Timeline (CAT-2-004)
  { words: ['take me to journal', 'go to journal', 'open journal', 'thinking timeline',
            'thought journal', 'journal tab', 'journal'], route: 'journal' },
];

/**
 * Resolve user input to a quick-nav route, or null.
 * Matches exact input, "go <dest>", "<dest> tab/page/section",
 * "take me to <dest>", "dugbee take me to <dest>", etc.
 * Longer phrases in each entry are listed first; iteration order ensures specificity.
 */
function resolveQuickNav(input: string): string | null {
  const lower = input.toLowerCase().trim()
    // Strip leading "dugbee" so "dugbee ide" → "ide"
    .replace(/^dugbee\s+/, '')
    // Strip common filler prefixes
    .replace(/^(?:please\s+)?(?:take me to|go to|open|switch to|navigate to|show me|open the|go)\s+(?:the\s+)?/, '')
    // Strip trailing decorators
    .replace(/\s+(?:tab|page|section|workspace|studio|panel|now|please)$/, '')
    .trim();

  for (const entry of QUICK_NAV) {
    for (const word of entry.words) {
      const wl = word.toLowerCase();
      if (lower === wl) return entry.route;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readInt(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = parseInt(localStorage.getItem(key) ?? '', 10);
    return isNaN(v) ? fallback : Math.max(min, Math.min(max, v));
  } catch { return fallback; }
}

const getHomeY = (h: number) => Math.max(4, (h - BEE_SIZE) / 2);

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `bee-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function isSpeechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/** Strip emojis, markdown, and noise that makes TTS sound robotic or choppy. */
function cleanForTTS(raw: string): string {
  return raw
    // ── Phonetic brand substitutions ──────────────────────────────────────────
    // "Trier" is pronounced "Tree-er" (like the German city).
    // TTS engines default to "TRY-er" which is wrong.
    // "Treear" = "tree" + "ear" — two clean syllables, Edge Neural / Piper read it correctly.
    .replace(/Trier\s+OS/gi, 'Treear OS')
    .replace(/\bTrier\b/gi, 'Treear')
    // Remove emoji (broad unicode ranges)
    .replace(/[\u{1F300}-\u{1FAFF}]/gu, '')
    .replace(/[\u{2600}-\u{27BF}]/gu, '')
    .replace(/[\u{FE00}-\u{FEFF}]/gu, '')
    // Strip markdown formatting — keep the inner text
    .replace(/\*{1,3}([^*\n]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_\n]+)_{1,3}/g, '$1')
    .replace(/`[^`\n]+`/g, '')          // inline code → drop entirely (sounds bad spoken)
    .replace(/```[\s\S]*?```/g, '')     // code blocks → drop
    .replace(/#{1,6}\s+/g, '')          // headings marker
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [text](url) → text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')    // images → drop
    // Clean up punctuation/spacing
    .replace(/^\s*[-*+•]\s+/gm, '')     // bullet points
    .replace(/^\s*\d+[.)]\s+/gm, '')    // numbered lists
    .replace(/\n{2,}/g, '. ')           // paragraph breaks → natural pause
    .replace(/\n/g, ' ')               // single newlines → space
    .replace(/\s{2,}/g, ' ')           // collapse whitespace
    .trim();
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function BeeStrip() {
  const { t } = useTranslation();

  // ── Resize state ─────────────────────────────────────────────────────────
  const [stripHeight, setStripHeight] = useState(() =>
    readInt('bee_strip_height', STRIP_H_DEFAULT, STRIP_H_MIN, STRIP_H_MAX));
  const [ctrlWidth, setCtrlWidth] = useState(() =>
    readInt('bee_ctrl_width', CTRL_W_DEFAULT, CTRL_W_MIN, CTRL_W_MAX));

  // Persist on change
  useEffect(() => { localStorage.setItem('bee_strip_height', String(stripHeight)); }, [stripHeight]);
  useEffect(() => { localStorage.setItem('bee_ctrl_width',  String(ctrlWidth));   }, [ctrlWidth]);

  // One-time cleanup: remove stale keys + migrate old narrow ctrl width to new default.
  useEffect(() => {
    try { localStorage.removeItem('bee_wake_word_enabled'); } catch { /* ignore */ }
    // If saved width was below the new minimum (was 160–270), reset it to the new default
    try {
      const saved = parseInt(localStorage.getItem('bee_ctrl_width') ?? '', 10);
      if (!isNaN(saved) && saved < CTRL_W_MIN) {
        localStorage.setItem('bee_ctrl_width', String(CTRL_W_DEFAULT));
        setCtrlWidth(CTRL_W_DEFAULT);
      }
    } catch { /* ignore */ }
  }, []);

  // ── Core state ─────────────────────────────────────────────────────────────
  const [beeState, setBeeState]     = useState<BeeState>('idle');
  const [responseText, setResponseText] = useState('');
  const [intentLabel, setIntentLabel]   = useState('');
  const [inputValue, setInputValue]     = useState('');
  const [isMuted, setIsMuted] = useState<boolean>(() => {
    try { return localStorage.getItem('bee_muted') === 'true'; } catch { return false; }
  });
  // COE-5-4: user-configurable silence patience window (0.8s / 1.5s / 3s)
  const [silenceThresholdMs, setSilenceThresholdMs] = useState<number>(() => {
    try { return parseInt(localStorage.getItem('coe_silence_ms') ?? '', 10) || 1500; } catch { return 1500; }
  });
  // micStatus tracked internally; VCC Audio Test shows the state to the user
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory]         = useState<HistoryRow[]>([]);
  const [showVCC, setShowVCC]         = useState(false);
  // ── Push-to-Talk + Conversation Mode state ────────────────────────────────
  // SAFETY: only ONE SpeechRecognition instance ever exists at a time.
  // Conversation mode is safe because we only reopen the mic AFTER TTS finishes —
  // never two concurrent instances. The sequence is:
  //   user speaks → STT result → DugBee thinks → TTS plays → mic reopens
  const [isListening, setIsListening] = useState(false);
  const [conversationMode, setConversationMode] = useState<boolean>(() => {
    try { return localStorage.getItem('bee_conv_mode') === 'true'; } catch { return false; }
  });
  const conversationModeRef = useRef(false); // mirror for closure access
  const convPendingRef   = useRef(false);            // set after STT result; triggers mic reopen after TTS
  const prevBeeStateRef  = useRef<BeeState>('idle'); // detect speaking→idle transition
  const startPTTRef      = useRef<(() => void) | null>(null); // always-current PTT fn for conv reopen
  const recognitionRef = useRef<SpeechRecognition | null>(null);

  // Persist conversation mode preference and keep ref in sync
  useEffect(() => {
    try { localStorage.setItem('bee_conv_mode', String(conversationMode)); } catch {}
    conversationModeRef.current = conversationMode;
  }, [conversationMode]);
  const [agentAttribution, setAgentAttribution] = useState<string | null>(null); // "Claude" | "ChatGPT" | null

  // ── Voice chat log — running Q&A with the selected brain ─────────────────────
  // Shown in the expandable panel below the bee-brain-row indicator.
  const [voiceLog, setVoiceLog]         = useState<VoiceExchange[]>([]);
  const [showVoiceLog, setShowVoiceLog] = useState(false);


  // ── Active brain routing indicator — syncs with TalkToSelector via localStorage ──
  const [activeBrainId, setActiveBrainId] = useState<string>(() => {
    try { return localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local'; } catch { return 'dugbee_local'; }
  });
  // Real liveness: true=server responding, false=offline, null=still checking
  const [brainServerLive, setBrainServerLive] = useState<boolean | null>(null);
  const [showDiag, setShowDiag]       = useState(false);
  const [diagData, setDiagData]       = useState<Record<string, unknown> | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagAction, setDiagAction]   = useState<string | null>(null); // 'starting'|'killing'|'testing'|null
  const [diagError, setDiagError]     = useState<string | null>(null); // last start/stop error message
  const [diagPos, setDiagPos]         = useState({ top: 0, left: 0 });
  const diagBtnRef                    = useRef<HTMLButtonElement>(null);
  // Voice Library
  // Actual port bee_server.py is listening on (may differ from 7874 if fallback fired)
  const [beePort, setBeePort]                 = useState(7874);
  const [showVoiceLib, setShowVoiceLib]       = useState(false);
  const [piperVoices, setPiperVoices]         = useState<PiperVoiceEntry[]>([]);
  const [edgeVoices, setEdgeVoices]           = useState<EdgeVoiceEntry[]>([]);
  const [voiceLibLoading, setVoiceLibLoading] = useState(false);
  const [voiceLibTab, setVoiceLibTab]         = useState<'edge' | 'piper'>('edge');
  const [voiceAction, setVoiceAction]         = useState<string | null>(null); // voice_id being acted on
  const pollTimerRef                          = useRef<ReturnType<typeof setInterval> | null>(null);
  // navConfirm removed — navigation is now immediate (no confirm step)

  // ── Refs ────────────────────────────────────────────────────────────────────
  const sessionId        = useRef(generateSessionId());
  const stripRef         = useRef<HTMLDivElement>(null);
  // Tracks when continuous silence began across no-speech restarts.
  // null = mic hasn't fired no-speech yet this session.
  // Set when first no-speech fires; reset when the user actually speaks.
  const silenceStartRef  = useRef<number | null>(null);
  // ── Conversation session state machine ────────────────────────────────────
  // Counts how many agent responses have arrived since the user last spoke.
  // Resets to 0 in rec.onresult; increments in bee:chat-response-ready.
  // Used to decide whether a patience phrase or closing phrase fires at 10 s.
  const unansweredAgentTurnsRef  = useRef(0);
  // Always-fresh reference to `speak` so the async patience/closing callbacks
  // never capture a stale closure from an earlier render.
  const speakRef         = useRef<(text: string) => Promise<void>>(async () => {});
  const floaterRef       = useRef<HTMLDivElement>(null);
  const controlsRef      = useRef<HTMLDivElement>(null);
  const inputRef         = useRef<HTMLInputElement>(null);
  const historyDrawerRef = useRef<HTMLDivElement>(null);

  // COE-5-4 — silence threshold mirror (ms) for use inside startPTT closure
  const silenceThresholdRef = useRef(silenceThresholdMs);
  // COE-1 — beeState mirror for use in event handlers without stale closures
  const beeStateRef       = useRef<BeeState>('idle');
  // COE-1 — last tab greeted + when, for cooldown + repeat-guard logic
  const lastGreetedTabRef = useRef<string | null>(null);
  const lastGreetedAtRef  = useRef<number>(0);

  // Spring physics — in refs so RAF never triggers re-renders
  const homeYRef      = useRef(getHomeY(stripHeight));
  const stripHeightRef = useRef(stripHeight);            // for Y-bounds in RAF
  const posRef        = useRef({ x: HOME_X, y: homeYRef.current });
  const velRef        = useRef({ x: 0,      y: 0 });
  const rafRef        = useRef<number>(0);
  const maxXRef       = useRef(400); // updated live from controlsRef
  // Bee flight state — horizontal drift direction + sine float phase
  const isAttentionRef  = useRef(false);
  const driftDirRef     = useRef(1);                           // +1 = right, -1 = left
  const floatPhaseRef   = useRef(Math.random() * Math.PI * 2); // randomise starting float phase
  // TTS playback handle — lets us stop the current voice before starting a new one
  const ttsStopRef = useRef<(() => void) | null>(null);
  // Streaming TTS sentence queue — sentences arrive from ChatWorkspace as chunks complete
  const sentenceQueueRef   = useRef<string[]>([]);
  const queueDrainingRef   = useRef(false);

  // getUserMedia on mount removed — triggered WebView2 PermissionRequested before
  // the app was ready, causing a renderer crash.  Mic permission is now surfaced
  // on-demand via VCC → 🎧 Audio Test → Test Microphone.

  // Keep homeY + stripHeight in sync with strip height changes
  useEffect(() => {
    homeYRef.current    = getHomeY(stripHeight);
    stripHeightRef.current = stripHeight;
  }, [stripHeight]);

  // ── Bee flight loop — slow horizontal drift + gentle sinusoidal vertical float ──
  useEffect(() => {
    const animate = (timestamp: number) => {
      const isAttn = isAttentionRef.current;
      const pos    = posRef.current;
      const vel    = velRef.current;
      const homeY  = homeYRef.current;
      const maxX   = maxXRef.current;
      const stripH = stripHeightRef.current;

      const floatAmt = stripH * FLOAT_FRACTION; // ±5% of strip height
      const yMin = Math.max(0,               homeY - floatAmt);
      const yMax = Math.min(stripH - BEE_SIZE, homeY + floatAmt);

      if (isAttn) {
        // ── Attention: spring to a steady hover position + tiny buzz ─────────
        const attnX = Math.max(20, maxX * 0.72);
        vel.x += (attnX - pos.x) * ATTN_SPRING;
        vel.y += (homeY  - pos.y) * ATTN_SPRING;
        vel.x *= ATTN_DAMPING;
        vel.y *= ATTN_DAMPING;
        vel.x += Math.sin(timestamp / 460)       * ATTN_HOVER_AMP;
        vel.y += Math.sin(timestamp / 640 + 1.1) * ATTN_HOVER_AMP;
        pos.x = Math.max(0,    Math.min(maxX,  pos.x + vel.x));
        pos.y = Math.max(yMin, Math.min(yMax,  pos.y + vel.y));

      } else {
        // ── Idle: slow horizontal drift with breathing speed + sine float ─────
        const driftSpeed = BEE_DRIFT_SPEED + Math.sin(timestamp / BEE_DRIFT_PERIOD * Math.PI * 2) * BEE_DRIFT_VAR;
        let nx = pos.x + driftSpeed * driftDirRef.current;
        if (nx >= maxX) { nx = maxX; driftDirRef.current = -1; }
        if (nx <= 0)    { nx = 0;    driftDirRef.current =  1; }

        floatPhaseRef.current += FLOAT_FREQ;
        const ny = Math.max(yMin, Math.min(yMax, homeY + Math.sin(floatPhaseRef.current) * floatAmt));

        pos.x = nx;
        pos.y = ny;
        vel.x = 0; vel.y = 0; // clear vel so attention spring starts from rest
      }

      if (floaterRef.current) {
        floaterRef.current.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
      }
      rafRef.current = requestAnimationFrame(animate);
    };
    rafRef.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafRef.current);
  }, []);

  // ── Keep maxXRef in sync — ResizeObserver instead of mousemove ──────────────
  useEffect(() => {
    const updateMaxX = () => {
      if (!stripRef.current || !controlsRef.current) return;
      const sr = stripRef.current.getBoundingClientRect();
      const cr = controlsRef.current.getBoundingClientRect();
      maxXRef.current = Math.max(BEE_SIZE, cr.left - sr.left - BEE_SIZE - 16);
    };
    updateMaxX();
    const ro = new ResizeObserver(updateMaxX);
    if (stripRef.current)    ro.observe(stripRef.current);
    if (controlsRef.current) ro.observe(controlsRef.current);
    return () => ro.disconnect();
  }, []);

  // ── Attention mode — flip the flag; RAF handles the motion switch ────────────
  useEffect(() => {
    const attentionStates: BeeState[] = ['thinking', 'speaking', 'listening', 'alert', 'happy'];
    isAttentionRef.current = attentionStates.includes(beeState);
  }, [beeState]);

  // ── Close history on outside click ──────────────────────────────────────────
  useEffect(() => {
    if (!showHistory) return;
    const handler = (e: MouseEvent) => {
      if (historyDrawerRef.current && !historyDrawerRef.current.contains(e.target as Node))
        setShowHistory(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showHistory]);

  // ── Close diagnostics panel on outside click ─────────────────────────────────
  useEffect(() => {
    if (!showDiag) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      // Don't close if clicking the toggle button or inside the panel
      if (diagBtnRef.current?.contains(target)) return;
      const panel = document.querySelector('.bee-diag-panel');
      if (panel && panel.contains(target)) return;
      setShowDiag(false);
    };
    // Slight delay so the open click doesn't immediately close it
    const tid = setTimeout(() => document.addEventListener('mousedown', handler), 50);
    return () => { clearTimeout(tid); document.removeEventListener('mousedown', handler); };
  }, [showDiag]);

  // ── Persist mute ────────────────────────────────────────────────────────────
  useEffect(() => {
    try { localStorage.setItem('bee_muted', String(isMuted)); } catch {}
  }, [isMuted]);

  // ── Persist silence threshold + keep ref in sync (COE-5-4) ──────────────────
  useEffect(() => {
    silenceThresholdRef.current = silenceThresholdMs;
    try { localStorage.setItem('coe_silence_ms', String(silenceThresholdMs)); } catch {}
  }, [silenceThresholdMs]);

  // ── Sync active brain ID from TalkToSelector ─────────────────────────────
  // Use CustomEvent ('bee:brain-changed') for same-window sync — window.storage
  // only fires across different browser tabs, never within the same app window.
  // Also keep the storage listener for cross-tab edge cases (e.g. devtools).
  useEffect(() => {
    const onBrainChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ id: string; label?: string }>).detail;
      if (detail?.id) {
        setActiveBrainId(detail.id);
        // Auto-enable conversation mode when a real model is selected so the
        // mic stays live for fluid back-and-forth — feels like talking to a person.
        // Switching back to dugbee_local turns it off.
        if (detail.id !== 'dugbee_local') {
          setConversationMode(true);
        } else {
          setConversationMode(false);
        }
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'bee_talk_to_active' && e.newValue != null) {
        setActiveBrainId(e.newValue);
      }
      // COE-5-1: pre-warm active brain when COE is turned ON so first response
      // comes from a warm model rather than a cold-start idle state.
      if (e.key === 'coe_active' && e.newValue === 'true') {
        const brainId = localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local';
        if (brainId && brainId !== 'dugbee_local') {
          invoke<boolean>('dugbee_ping_brain', { brainId }).catch(() => {});
        }
      }
    };
    window.addEventListener('bee:brain-changed', onBrainChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('bee:brain-changed', onBrainChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // ── Real brain liveness polling ───────────────────────────────────────────
  // Ping the selected brain's server every 5 s so the bee-brain-row badge
  // shows actual status (green=live, red=offline) not just "selected".
  useEffect(() => {
    let alive = true;
    const ping = async (id: string) => {
      if (!id || id === 'dugbee_local') { if (alive) setBrainServerLive(null); return; }
      try {
        const live = await invoke<boolean>('dugbee_ping_brain', { brainId: id });
        if (alive) setBrainServerLive(live);
      } catch { if (alive) setBrainServerLive(null); }
    };
    ping(activeBrainId);
    const timer = setInterval(() => ping(activeBrainId), 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [activeBrainId]);

  // (conversation mode persists; persistent wake-word mode is not wired)

  // ── Resize — HEIGHT (bottom drag handle) ─────────────────────────────────────
  const onHeightDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startY  = e.clientY;
    const startH  = stripHeight;
    document.body.style.cursor = 'ns-resize';

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(STRIP_H_MIN, Math.min(STRIP_H_MAX, startH + (ev.clientY - startY)));
      setStripHeight(next);
    };
    const onUp = () => {
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [stripHeight]);

  // ── Resize — CONTROLS WIDTH (left-edge drag handle on controls panel) ─────────
  const onCtrlDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX  = e.clientX;
    const startW  = ctrlWidth;
    document.body.style.cursor = 'ew-resize';

    const onMove = (ev: MouseEvent) => {
      // dragging LEFT = wider controls; dragging RIGHT = narrower
      const next = Math.max(CTRL_W_MIN, Math.min(CTRL_W_MAX, startW - (ev.clientX - startX)));
      setCtrlWidth(next);
    };
    const onUp = () => {
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [ctrlWidth]);

  // ── TTS — Edge Neural (via bee_server) → Web Speech fallback ───────────────
  //
  // SPEAKER ARBITRATION: this function is the single gateway for all TTS output.
  // It ALWAYS aborts any active speech recognizer before playing audio, so the
  // mic can never capture TTS speaker output and create a feedback loop.
  //
  // AWAITABLE: both the Edge TTS and Web Speech paths now resolve a Promise only
  // when audio playback is fully complete (not when it starts).  This means
  // callers that do `await speak(...)` block until the voice finishes speaking —
  // the mic reopen logic in bee:chat-response-ready therefore fires AFTER TTS ends,
  // with an additional 500 ms debounce from the speaking→idle useEffect.
  const speak = useCallback(async (rawText: string) => {
    if (isMuted) return;

    // ── Speaker arbitration — kill the mic before playing TTS ─────────────────
    // If the speech recognizer is running (e.g. during a no-speech restart cycle),
    // abort it now so it cannot transcribe speaker audio as user input.
    silenceStartRef.current = null; // stop any in-flight no-speech restart
    if (recognitionRef.current) {
      try { recognitionRef.current.abort(); } catch { /* ignore */ }
      recognitionRef.current = null;
      setIsListening(false);
      setBeeState(prev => prev === 'listening' ? 'idle' : prev);
    }

    // Stop whatever TTS is currently playing before starting a new one
    if (ttsStopRef.current) { ttsStopRef.current(); ttsStopRef.current = null; }

    // Strip emojis and markdown so the neural voice stays smooth and natural
    const text = cleanForTTS(rawText);
    if (!text) return;

    try {
      const headers = await beeTtsJsonHeaders();
      const res = await fetch(`http://127.0.0.1:${beePort}/speak`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(15000),
      });

      if (res.ok) {
        // Decode with Web Audio API — most reliable in Tauri WebView,
        // bypasses autoplay-policy edge cases that can corrupt HTMLAudioElement.
        const arrayBuf = await res.arrayBuffer();
        const ctx      = new AudioContext();
        let   stopped  = false;

        // playbackDone resolves when audio finishes OR when forcibly stopped.
        // Without this Promise, `await speak()` returned before audio completed
        // and the mic would reopen while TTS was still playing.
        let resolvePlayback!: () => void;
        const playbackDone = new Promise<void>(resolve => { resolvePlayback = resolve; });

        ttsStopRef.current = () => {
          stopped = true;
          try { ctx.close(); } catch { /* ignore */ }
          setBeeState('idle');
          resolvePlayback(); // unblock any awaiting caller
        };

        try {
          const decoded = await ctx.decodeAudioData(arrayBuf);
          if (stopped) { resolvePlayback(); return; }

          const source = ctx.createBufferSource();
          source.buffer = decoded;
          source.connect(ctx.destination);
          setBeeState('speaking');
          source.start(0);
          source.onended = () => {
            if (!stopped) setBeeState('idle');
            try { ctx.close(); } catch { /* ignore */ }
            ttsStopRef.current = null;
            resolvePlayback(); // audio done — unblock caller
          };
        } catch (decodeErr) {
          console.error('[BeeStrip] AudioContext decode failed:', decodeErr);
          ctx.close();
          ttsStopRef.current = null;
          resolvePlayback();
          throw decodeErr; // fall through to Web Speech
        }

        await playbackDone; // wait until audio finishes or is stopped
        return;
      } else {
        console.warn('[BeeStrip] bee_server /speak returned', res.status, '— falling back to Web Speech');
      }
    } catch (err) {
      console.warn('[BeeStrip] bee_server /speak failed:', err, '— falling back to Web Speech');
    }

    // Web Speech API — last-resort fallback (only fires if server is unreachable)
    if (!isSpeechAvailable()) {
      setBeeState('happy');
      setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 1200);
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate   = 1.0;
    utter.pitch  = 1.0;
    utter.volume = 0.9;
    utter.onstart = () => setBeeState('speaking');
    // Await completion so the mic never reopens while the utterance is playing
    await new Promise<void>(resolve => {
      utter.onend   = () => { setBeeState('idle'); resolve(); };
      utter.onerror = () => { setBeeState('idle'); resolve(); };
      window.speechSynthesis.speak(utter);
    });
  }, [isMuted, beePort]);

  // Keep speakRef always pointing at the latest speak closure so that async
  // callbacks in startPTT (patience / closing phrases) never go stale.
  useEffect(() => { speakRef.current = speak; }, [speak]);

  // Keep beeStateRef in sync so COE event handlers can read current state without
  // capturing stale closures.
  useEffect(() => { beeStateRef.current = beeState; }, [beeState]);

  // COE-1 — Tab awareness: greet the user when they switch tabs while COE is ON.
  // Guards: no interrupt if speaking/thinking, 60 s global cooldown, 5 min same-tab repeat guard.
  useEffect(() => {
    const handler = (e: Event) => {
      const { tab, timestamp } = (e as CustomEvent<{ tab: string; timestamp: number }>).detail;
      const greeting = TAB_GREETINGS[tab];
      if (!greeting) return;

      // Never interrupt an active response
      const state = beeStateRef.current;
      if (state === 'speaking' || state === 'thinking') return;

      const lastTab = lastGreetedTabRef.current;
      const elapsed = timestamp - lastGreetedAtRef.current;

      // Same tab: only re-greet after 5 minutes away
      if (tab === lastTab && elapsed < 5 * 60 * 1000) return;

      // Global cooldown: 60 s between any tab-change greetings
      if (elapsed < 60_000) return;

      lastGreetedTabRef.current = tab;
      lastGreetedAtRef.current  = timestamp;
      speakRef.current(greeting);
    };

    window.addEventListener('coe:tab_changed', handler);
    return () => window.removeEventListener('coe:tab_changed', handler);
  }, []); // speakRef + beeStateRef are refs — stable, no deps needed

  // ── Voice read-back — speak the Chat model's response when voice-triggered ──
  // ChatWorkspace emits 'bee:chat-response-ready' when a bee:send-to-chat session
  // completes.  We truncate for TTS comfort (200 words) and strip markdown.
  //
  // speak() is now fully awaitable — it resolves only when audio finishes AND
  // kills any active SR at the start.  So:
  //   • No setBeeState wrappers needed here (speak() handles 'speaking'→'idle' internally)
  //   • The speaking→idle useEffect fires AFTER TTS completes, reopening the mic
  //     with the correct 500 ms debounce
  useEffect(() => {
    const handler = async (e: Event) => {
      const { text } = (e as CustomEvent<{ text: string; modelName: string }>).detail;
      if (!text) return;
      // Agent responded — track for conversation session state machine.
      // (reset to 0 happens in rec.onresult when user speaks)
      unansweredAgentTurnsRef.current += 1;
      // Truncate to first 200 words so a long essay doesn't become a lecture
      const words = text.replace(/```[\s\S]*?```/g, '').trim().split(/\s+/);
      const speakText = words.length > 200
        ? words.slice(0, 200).join(' ') + '…'
        : words.join(' ');
      // speak() aborts any live SR, sets 'speaking', plays audio, sets 'idle' when done
      await speak(speakText);
    };
    window.addEventListener('bee:chat-response-ready', handler);
    return () => window.removeEventListener('bee:chat-response-ready', handler);
  }, [speak]);

  // ── Streaming TTS — speak each sentence as soon as it arrives from ChatWorkspace ──
  // ChatWorkspace dispatches 'bee:chat-sentence' for every completed sentence boundary
  // during a voice-triggered stream, rather than waiting for the full response.
  // Sentences are queued so overlapping TTS calls never collide.
  useEffect(() => {
    const drainQueue = async () => {
      if (queueDrainingRef.current) return;
      queueDrainingRef.current = true;
      try {
        while (sentenceQueueRef.current.length > 0) {
          const sentence = sentenceQueueRef.current.shift()!;
          await speakRef.current(sentence);
        }
      } finally {
        queueDrainingRef.current = false;
      }
    };

    const handler = (e: Event) => {
      const { text } = (e as CustomEvent<{ text: string }>).detail;
      if (!text?.trim()) return;
      unansweredAgentTurnsRef.current += 1;
      sentenceQueueRef.current.push(text.trim());
      drainQueue();
    };

    window.addEventListener('bee:chat-sentence', handler);
    return () => {
      window.removeEventListener('bee:chat-sentence', handler);
      sentenceQueueRef.current = [];
    };
  }, []); // speakRef + unansweredAgentTurnsRef are refs — stable, no deps needed

  // ── COE-6: Per-Tab Collaboration Mode listeners ──────────────────────────────
  // Each workspace dispatches typed custom events when significant things happen.
  // BeeStrip announces them via DugBee voice when COE is active.
  // 60 s cooldown per event type prevents repetitive narration.
  useEffect(() => {
    const lastAt: Record<string, number> = {};
    const guard = (key: string, ms = 60_000): boolean => {
      const now = Date.now();
      if (now - (lastAt[key] ?? 0) < ms) return false;
      lastAt[key] = now;
      return true;
    };
    const canSpeak = () => {
      const state = beeStateRef.current;
      return state !== 'speaking' && state !== 'thinking';
    };
    const isCoeOn = () => localStorage.getItem('coe_active') === 'true';

    // COE-6-2: Music generation
    const onMusic = (e: Event) => {
      if (!isCoeOn() || !canSpeak()) return;
      const { type, style, duration, hasAudio } =
        (e as CustomEvent<{ type: string; style?: string; duration?: number; hasAudio?: boolean }>).detail;
      if (type === 'generating') {
        if (!guard('music:gen')) return;
        const dur = duration ?? 30;
        const styleNote = style && style.length > 0 ? ` using ${style}` : '';
        speakRef.current(`Generating ${dur} seconds${styleNote}. I'll let you know when it's ready.`);
      } else if (type === 'done') {
        if (!guard('music:done')) return;
        speakRef.current(hasAudio
          ? "Your track is done — want to hear it, or should I tweak the prompt?"
          : "Generation finished but there was an issue with the audio file.");
      }
    };

    // COE-6-3: AI Web navigation
    const onWeb = (e: Event) => {
      if (!isCoeOn() || !canSpeak() || !guard('web:nav')) return;
      const { url, title } = (e as CustomEvent<{ url: string; title: string }>).detail;
      let hostname = url;
      try { hostname = new URL(url).hostname; } catch { /* keep raw url */ }
      const label = title || hostname;
      speakRef.current(`You're on ${label}. Want me to summarise the page, or are you looking for something specific?`);
    };

    // COE-6-4: Colosseum match events
    const onColosseum = (e: Event) => {
      if (!isCoeOn() || !canSpeak()) return;
      const { type, matchType, outcome } =
        (e as CustomEvent<{ type: string; matchType?: string; outcome?: string }>).detail;
      if (type === 'started') {
        if (!guard('col:start')) return;
        const modeLabel = matchType === 'human_agent' ? 'human vs agent' : 'agent vs agent';
        speakRef.current(`Match started — ${modeLabel}. I'll watch and give you commentary when it's done.`);
      } else if (type === 'complete') {
        if (!guard('col:done')) return;
        const result = outcome?.includes('draw') ? 'a draw'
          : outcome?.includes('a_wins') ? 'Model A wins'
          : outcome?.includes('b_wins') ? 'Model B wins'
          : 'complete';
        speakRef.current(`Match ${result}. Want to see the stats, or run another?`);
      }
    };

    // COE-6-5: P2P peer events
    const onPeer = (e: Event) => {
      if (!isCoeOn() || !canSpeak()) return;
      const { type } = (e as CustomEvent<{ type: string }>).detail;
      if (type === 'connected') {
        if (!guard('p2p:join', 30_000)) return;
        speakRef.current("Your peer just joined the session.");
      } else if (type === 'disconnected') {
        if (!guard('p2p:left', 30_000)) return;
        speakRef.current("Your peer left the session.");
      }
    };

    // COE-6-1: Chat response read-back (non-voice-triggered)
    const onChatResp = (e: Event) => {
      if (!isCoeOn() || !canSpeak() || !guard('chat:resp', 15_000)) return;
      const { text } = (e as CustomEvent<{ text: string }>).detail;
      if (!text) return;
      // Speak just the first 120 chars as a brief acknowledgement
      const snippet = text.replace(/```[\s\S]*?```/g, '').trim().slice(0, 120);
      const brief = snippet.length < text.replace(/```[\s\S]*?```/g, '').trim().length
        ? snippet + '…'
        : snippet;
      speakRef.current(`Chat response: ${brief}`);
    };

    window.addEventListener('coe:music_event',    onMusic);
    window.addEventListener('coe:web_navigated',  onWeb);
    window.addEventListener('coe:colosseum_event', onColosseum);
    window.addEventListener('coe:peer_event',     onPeer);
    window.addEventListener('coe:chat_response',  onChatResp);
    return () => {
      window.removeEventListener('coe:music_event',    onMusic);
      window.removeEventListener('coe:web_navigated',  onWeb);
      window.removeEventListener('coe:colosseum_event', onColosseum);
      window.removeEventListener('coe:peer_event',     onPeer);
      window.removeEventListener('coe:chat_response',  onChatResp);
    };
  }, []); // all refs — stable, no deps needed

  // ── 13-B-4: DugBee alarm fired ───────────────────────────────────────────────
  // Listens for bee:alarm_fired from the Rust alarm ticker, plays a chime,
  // and speaks the greeting via DugBee TTS.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<{ message: string }>('bee:alarm_fired', (e) => {
      setBeeState('alert');
      // Play a short chime using the Web Audio API
      try {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.type = 'sine'; osc.frequency.setValueAtTime(880, ctx.currentTime);
        gain.gain.setValueAtTime(0.4, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 1.2);
        osc.start(); osc.stop(ctx.currentTime + 1.2);
      } catch { /* AudioContext unavailable */ }
      speakRef.current(e.payload.message);
    }).then(fn => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []); // speakRef is a ref — stable

  // ── Submit ──────────────────────────────────────────────────────────────────
  const handleSubmit = useCallback(async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || beeState === 'thinking') return;

    // ── Quick-nav shortcuts — "IDE", "chat", "colosseum", "go to music" etc. ──
    // Runs BEFORE the template engine so short inputs navigate instantly.
    const quickRoute = resolveQuickNav(trimmed);
    if (quickRoute) {
      const label = NAV_LABELS[quickRoute] ?? quickRoute;
      const tabId = ROUTE_TO_TAB[quickRoute] ?? quickRoute;
      setResponseText(`➡️ Taking you to ${label} now.`);
      setIntentLabel('navigation');
      invoke('bee_log_turn', {
        sessionId: sessionId.current, turn: 'bee',
        inputText: trimmed, responseText: `Taking you to ${label} now.`, responseSource: 'quick_nav',
        intent: 'navigation', intentConfidence: 1.0, latencyMs: 0,
      }).catch(() => {});
      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: tabId }));
      setBeeState('happy');
      if (!isMuted) speak(`Taking you to ${label} now.`);
      setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 2000);
      return;
    }

    // ── Simon Says — "say [text]" or "simon says [text]" ──────────────────────
    const simonMatch =
      trimmed.match(/^(?:dugbee\s+)?say\s+(.+)/i) ??
      trimmed.match(/^simon says?\s+(.+)/i);
    if (simonMatch) {
      const textToSay = simonMatch[1].trim();
      if (textToSay) {
        setBeeState('speaking');
        setResponseText(`🗣️ "${textToSay}"`);
        setIntentLabel('echo');
        invoke('bee_log_turn', {
          sessionId: sessionId.current, turn: 'user',
          inputText: trimmed, responseText: '', responseSource: 'user',
          intent: null, intentConfidence: null, latencyMs: null,
        }).catch(() => {});
        invoke('bee_log_turn', {
          sessionId: sessionId.current, turn: 'bee',
          inputText: trimmed, responseText: textToSay, responseSource: 'echo',
          intent: 'echo', intentConfidence: 1.0, latencyMs: 0,
        }).catch(() => {});
        if (!isMuted) await speak(textToSay);
        else setBeeState('muted');
        return;
      }
    }

    // ── Routing phrase handling after typed/browser-ASR text exists ──────────
    // "OK Claude - question"  /  "Hey Chat GPT - question"  /
    // "Hi Open AI - question"  /  "OK Deep Seek - question"  etc.
    //
    // The model phrase (1–3 words) overrides the TALK TO: dropdown for this query.
    // A separator (dash, em-dash, comma) is REQUIRED between the model name and the
    // question so "Hey there, how are you?" is NOT accidentally intercepted.
    // Supported prefixes: ok, okay, hey, hi, hello
    // Supported model phrases: see WAKE_WORD_BRAIN_IDS above (includes spaced variants)
    let activeText = trimmed;
    const wakeMatch = trimmed.match(
      /^(?:ok|okay|hey|hi|hello)\s+([\w]+(?:\s+[\w]+){0,2})\s*[-–—,]\s*(.+)/i
    );
    if (wakeMatch) {
      const modelKey  = wakeMatch[1].toLowerCase().trim();
      const question  = wakeMatch[2].trim();
      const brainId   = WAKE_WORD_BRAIN_IDS[modelKey];
      const brainArg  = brainId ? brainArgForWakeWordId(brainId) : null;
      if (brainId && brainArg) {
        // Only override the Rust brain if the current selection is different.
        // If the user already has e.g. "deepseek-v4-flash" selected and says
        // "OK DeepSeek - …", we keep their catalog model — just enable escalation.
        const wakeType = (brainArg as Record<string, string>).type ?? '';
        let needsBrainSwitch = true;
        try {
          await invoke('dugbee_brain_get_state');
          // If there's already a session active with the same provider, don't override
          const currentId = (() => { try { return localStorage.getItem('bee_talk_to_active') ?? ''; } catch { return ''; } })();
          // Same top-level provider type means no switch needed
          if (currentId && currentId !== 'dugbee_local') {
            // Map active ids to their brain type string
            const idToType: Record<string, string> = {
              deepseek_api: 'deep_seek', anthropic_api: 'anthropic',
              openai_api: 'open_a_i', google_api: 'google',
              groq_api: 'groq', mistral_api: 'mistral',
              xai_api: 'xai', openrouter_api: 'open_router',
              bitnet: 'bit_net',
            };
            const currentType = idToType[currentId] ?? (currentId.startsWith('ollama_') ? 'ollama' : '');
            if (currentType && currentType === wakeType) needsBrainSwitch = false;
          }
        } catch { /* non-fatal — fall through to switch */ }

        if (needsBrainSwitch) {
          try {
            await invoke('dugbee_brain_set_default', { brain: brainArg });
          } catch (e) { console.warn('[BeeStrip] routing phrase brain set failed:', e); }
          try { localStorage.setItem('bee_talk_to_active', brainId); } catch {}
          window.dispatchEvent(new CustomEvent('bee:brain-changed', { detail: { id: brainId } }));
          setActiveBrainId(brainId);
          // Also add the model to Chat's selected models — same as selecting from dropdown
          window.dispatchEvent(new CustomEvent('bee:add-to-chat', {
            detail: { talkToId: brainId, group: 'api' },
          }));
        }
        // Always ensure auto-escalate is on with zero threshold for routing phrases
        try {
          await invoke('dugbee_brain_set_auto_escalate', { enabled: true, threshold: 0.0 });
        } catch (e) { console.warn('[BeeStrip] routing phrase escalate set failed:', e); }

        // For local brains: if the server isn't running, start it before asking
        const isLocal = brainId === 'bitnet' || brainId.startsWith('ollama_');
        if (isLocal) {
          try {
            const alive = await invoke<boolean>('dugbee_ping_brain', { brainId });
            if (!alive) {
              setBeeState('thinking');
              setResponseText(`⏳ Starting ${modelKey} server — just a moment…`);
              await invoke('dugbee_start_local_brain', { brainId });
              // Poll until up or 30 s timeout
              const deadline = Date.now() + 30_000;
              let up = false;
              while (Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 1500));
                const nowAlive = await invoke<boolean>('dugbee_ping_brain', { brainId });
                setBrainServerLive(nowAlive);
                if (nowAlive) { up = true; break; }
              }
              if (!up) {
                setResponseText(`⚠️ ${modelKey} server didn't start in time. Is the engine installed?`);
                setBeeState('alert');
                setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 4000);
                return;
              }
            } else {
              setBrainServerLive(true);
            }
          } catch { /* ping/start errors are non-fatal — let query fail naturally */ }
        }

        // Continue with just the question, not the full "OK Claude - question" string
        activeText = question;
      }
    }

    // ── Chat-voice mode ──────────────────────────────────────────────────────
    // When a real model is selected in TALK TO (not DugBee-only), voice input
    // goes straight to Chat as a prompt.  The agent responds in the Chat panel
    // like any typed message — DugBee is just the voice input layer.
    // Re-read localStorage here because routing phrase handling may have just updated it.
    const effectiveBrainId = (() => {
      try { return localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local'; } catch { return 'dugbee_local'; }
    })();
    if (effectiveBrainId !== 'dugbee_local') {
      const chatText = stripDugBeeAddress(activeText);
      window.dispatchEvent(new CustomEvent('bee:send-to-chat', {
        detail: { text: chatText, talkToId: effectiveBrainId },
      }));
      setBeeState('happy');
      const friendlyName = (() => {
        if (effectiveBrainId === 'anthropic_api')  return 'Claude';
        if (effectiveBrainId === 'openai_api')     return 'ChatGPT';
        if (effectiveBrainId === 'google_api')     return 'Gemini';
        if (effectiveBrainId === 'deepseek_api')   return 'DeepSeek';
        if (effectiveBrainId === 'groq_api')       return 'Groq';
        if (effectiveBrainId === 'mistral_api')    return 'Mistral';
        if (effectiveBrainId === 'xai_api')        return 'Grok';
        if (effectiveBrainId === 'openrouter_api') return 'OpenRouter';
        if (effectiveBrainId === 'bitnet')         return 'BitNet';
        if (effectiveBrainId.startsWith('ollama_')) return effectiveBrainId.slice(7).replace(/_/g, ':');
        try { return localStorage.getItem('bee_talk_to_label') ?? 'Chat'; } catch { return 'Chat'; }
      })();
      setResponseText(`📤 Sent to ${friendlyName} in Chat`);
      setTimeout(() => { setResponseText(''); setBeeState(isMuted ? 'muted' : 'idle'); }, 2500);
      return;
    }

    setBeeState('thinking');
    setResponseText('');
    setIntentLabel('');
    const startMs = Date.now();
    try {
      const res = await invoke<BeeResponse>('bee_get_response', { userText: activeText });
      const latencyMs = Date.now() - startMs;

      // COE-3-4: extract [POINT: selector] directives and strip from display/spoken text
      const { clean: cleanedResponse, selectors: pointSelectors } = extractPointDirectives(res.response);
      if (pointSelectors.length > 0) {
        const coeWin = window as Window & { setCoeAiCursor?: (pos: { x: number; y: number } | null, target?: string) => void };
        if (coeWin.setCoeAiCursor) {
          for (const sel of pointSelectors) {
            const coord = coeLocate(sel);
            if (coord) { coeWin.setCoeAiCursor(coord, sel); break; } // point at first found element
          }
        }
      }
      const displayResponse = pointSelectors.length > 0 ? cleanedResponse : res.response;

      const attrMatch = displayResponse.match(/^(Claude|ChatGPT|the local model)\s+says?:\s*/i);
      setAgentAttribution(attrMatch ? attrMatch[1] : null);
      setResponseText(displayResponse);
      setIntentLabel(res.intent ?? '');
      invoke('bee_log_turn', {
        sessionId: sessionId.current, turn: 'user',
        inputText: activeText, responseText: '', responseSource: 'user',
        intent: null, intentConfidence: null, latencyMs: null,
      }).catch(() => {});
      invoke('bee_log_turn', {
        sessionId: sessionId.current, turn: 'bee',
        inputText: activeText, responseText: res.response, responseSource: res.source,
        intent: res.intent, intentConfidence: res.confidence, latencyMs,
      }).catch(() => {});

      // ── Voice log — push to inline chat log if this came from a real brain ──
      // (template/fallback responses are DugBee answering from skills, not a model)
      if (res.source === 'brain' || res.source === 'brain:premium') {
        const curBrainLabel = (() => {
          const id = (localStorage.getItem('bee_talk_to_active') ?? 'dugbee_local');
          if (!id || id === 'dugbee_local') return null;
          if (id === 'anthropic_api')  return { icon: '🎭', name: 'Claude' };
          if (id === 'openai_api')     return { icon: '🤖', name: 'ChatGPT' };
          if (id === 'google_api')     return { icon: '🔮', name: 'Gemini' };
          if (id === 'deepseek_api')   return { icon: '🌊', name: 'DeepSeek' };
          if (id === 'groq_api')       return { icon: '⚡', name: 'Groq' };
          if (id === 'mistral_api')    return { icon: '🌬️', name: 'Mistral' };
          if (id === 'xai_api')        return { icon: '✦', name: 'Grok' };
          if (id === 'openrouter_api') return { icon: '🔀', name: 'OpenRouter' };
          if (id === 'bitnet')         return { icon: '⚡', name: 'BitNet' };
          if (id.startsWith('ollama_')) return { icon: '🦙', name: `Ollama · ${id.slice(7).replace(/_/g, ':')}` };
          // Catalog model UUID — use stored display label
          const lbl = (() => { try { return localStorage.getItem('bee_talk_to_label') ?? ''; } catch { return ''; } })();
          return { icon: '🤖', name: lbl || id };
        })();
        if (curBrainLabel) {
          const exchange: VoiceExchange = {
            id: crypto.randomUUID(),
            userText: stripDugBeeAddress(activeText),
            answer: displayResponse,
            brainName: curBrainLabel.name,
            brainIcon: curBrainLabel.icon,
            ts: Date.now(),
          };
          setVoiceLog(prev => [...prev, exchange]);
          setShowVoiceLog(true); // auto-open log when first exchange arrives
        }

      }

      if (!isMuted) await speak(displayResponse); else setBeeState('muted');

      if (res.navigate_to) {
        const label = NAV_LABELS[res.navigate_to] ?? res.navigate_to;
        const tabId = ROUTE_TO_TAB[res.navigate_to] ?? res.navigate_to;
        window.dispatchEvent(new CustomEvent('navigate:tab', { detail: tabId }));
        setResponseText(t('bee.nav.done', 'Done! You\'re now in {label}.').replace('{label}', label));
        setBeeState('happy');
        if (!isMuted) speak(t('bee.nav.done', 'Done! You\'re now in {label}.').replace('{label}', label));
        setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 2000);
      }
    } catch (err) {
      console.error('[BeeStrip] bee_get_response error:', err);
      setResponseText(t('bee.error', 'I hit a snag — try again in a moment.'));
      setBeeState('alert');
      setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 3000);
    }
  }, [beeState, isMuted, speak]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { handleSubmit(inputValue); setInputValue(''); }
  };
  const handleSendClick = () => {
    handleSubmit(inputValue); setInputValue(''); inputRef.current?.focus();
  };

  // executeNavigation removed — navigation fires immediately in handleSubmit

  // ── Voice diagnostics ────────────────────────────────────────────────────────

  /** Refresh the actual port from Rust (SERVER_PORT_ACTUAL) and store it. */
  const refreshBeePort = useCallback(async () => {
    try {
      const port = await invoke<number>('bee_tts_port');
      if (port > 0) setBeePort(port);
      return port;
    } catch { return 7874; }
  }, []);

  const fetchDiag = useCallback(async () => {
    setDiagLoading(true);
    // Always get the latest port before fetching — in case a fallback was used
    const port = await refreshBeePort();
    try {
      const headers = await beeTtsAuthHeaders();
      const serverRes = await fetch(`http://127.0.0.1:${port}/diagnostics`, {
        headers,
        signal: AbortSignal.timeout(3000),
      });
      if (serverRes.ok) {
        setDiagData(await serverRes.json());
      } else {
        setDiagData({ server: 'error', last_error: `HTTP ${serverRes.status}` });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setDiagData({ server: 'offline', last_error: msg || 'Connection refused — server not running', last_fallback_reason: 'bee_server.py not running — Web Speech fallback active' });
    } finally {
      setDiagLoading(false);
    }
  }, [refreshBeePort]);

  // ── Auto-refresh diagnostics while panel is open and server is offline ───────
  useEffect(() => {
    if (!showDiag) return;
    if (diagData?.server === 'online') return;
    // Poll every 3 s until the server comes online or the panel closes
    const timer = setInterval(async () => {
      await fetchDiag();
    }, 3000);
    return () => clearInterval(timer);
  }, [showDiag, diagData?.server, fetchDiag]);

  const toggleDiag = useCallback(() => {
    setShowDiag(prev => {
      if (!prev) {
        fetchDiag(); // refresh on open
        // Calculate viewport position for the fixed portal panel
        if (diagBtnRef.current) {
          const rect = diagBtnRef.current.getBoundingClientRect();
          const PANEL_W = 334;
          // Open BELOW the button, LEFT-aligned to button's right edge
          // so the panel grows downward and to the left
          const rawLeft = rect.right - PANEL_W;
          const clampedLeft = Math.max(8, Math.min(rawLeft, window.innerWidth - PANEL_W - 8));
          setDiagPos({
            top: rect.bottom + 6,
            left: clampedLeft,
          });
        }
      }
      return !prev;
    });
  }, [beePort, fetchDiag]);

  const startBeeServer = useCallback(async () => {
    setDiagAction('starting');
    setDiagError(null);
    try {
      await invoke('start_bee_tts_server');
      setDiagError(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn('[BeeStrip] start_bee_tts_server error:', msg);
      setDiagError(msg);
    }
    // Wait a moment then refresh diagnostics
    setTimeout(async () => { await fetchDiag(); setDiagAction(null); }, 2000);
  }, [fetchDiag]);

  const killBeeServer = useCallback(async () => {
    setDiagAction('killing');
    setDiagError(null);
    try {
      await invoke('stop_bee_tts_server');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn('[BeeStrip] stop_bee_tts_server error:', msg);
      setDiagError(msg);
    }
    setTimeout(async () => { await fetchDiag(); setDiagAction(null); }, 800);
  }, [fetchDiag]);

  const restartBeeServer = useCallback(async () => {
    setDiagAction('restarting');
    setDiagError(null);
    try {
      await invoke('stop_bee_tts_server');
    } catch { /* ok if not running */ }
    // stop_bee_tts_server already waits 500 ms internally; add a bit more buffer
    await new Promise(r => setTimeout(r, 600));
    try {
      await invoke('start_bee_tts_server');
      setDiagError(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn('[BeeStrip] restart start error:', msg);
      setDiagError(msg);
    }
    setTimeout(async () => { await fetchDiag(); setDiagAction(null); }, 2000);
  }, [fetchDiag]);

  const testBeeVoice = useCallback(async () => {
    setDiagAction('testing');
    try {
      const headers = await beeTtsJsonHeaders();
      const res = await fetch(`http://127.0.0.1:${beePort}/speak`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: "DugBee voice test. Neural voice confirmed." }),
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) {
        const buf = await res.arrayBuffer();
        const ctx = new AudioContext();
        const decoded = await ctx.decodeAudioData(buf);
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.connect(ctx.destination);
        src.start(0);
        src.onended = () => ctx.close();
      }
    } catch (e) {
      console.warn('[BeeStrip] voice test failed:', e);
    }
    setTimeout(async () => { await fetchDiag(); setDiagAction(null); }, 1500);
  }, [fetchDiag]);

  // ── Voice Library ────────────────────────────────────────────────────────────

  const loadVoiceLib = useCallback(async () => {
    setVoiceLibLoading(true);
    try {
      const headers = await beeTtsAuthHeaders();
      const [piperRes, edgeRes] = await Promise.all([
        fetch(`http://127.0.0.1:${beePort}/voices`, {
          headers,
          signal: AbortSignal.timeout(4000),
        }),
        fetch(`http://127.0.0.1:${beePort}/voices/edge`, {
          headers,
          signal: AbortSignal.timeout(4000),
        }),
      ]);
      if (piperRes.ok) {
        const d = await piperRes.json();
        setPiperVoices(d.voices ?? []);
      }
      if (edgeRes.ok) {
        const d = await edgeRes.json();
        setEdgeVoices(d.voices ?? []);
      }
    } catch {
      // server offline — leave lists empty
    }
    setVoiceLibLoading(false);
  }, [beePort]);

  const startVoiceDownload = useCallback(async (voiceId: string) => {
    setVoiceAction(voiceId);
    try {
      const jsonHeaders = await beeTtsJsonHeaders();
      const authHeaders = await beeTtsAuthHeaders();
      await fetch(`http://127.0.0.1:${beePort}/voices/download`, {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ voice_id: voiceId }),
        signal: AbortSignal.timeout(4000),
      });
      // Poll for progress every 2s
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      pollTimerRef.current = setInterval(async () => {
        try {
          const r = await fetch(`http://127.0.0.1:${beePort}/voices/progress/${voiceId}`,
            { headers: authHeaders, signal: AbortSignal.timeout(3000) });
          if (r.ok) {
            const d = await r.json();
            setPiperVoices(prev => prev.map(v =>
              v.voice_id === voiceId
                ? { ...v, download_status: d.status, download_progress: d.progress,
                    downloaded: d.status === 'done', download_error: d.error ?? null }
                : v
            ));
            if (d.status === 'done' || d.status === 'error') {
              if (pollTimerRef.current) clearInterval(pollTimerRef.current);
              setVoiceAction(null);
              await loadVoiceLib();
            }
          }
        } catch { /* poll error — ignore */ }
      }, 2000);
    } catch (e) {
      console.warn('[BeeStrip] voice download failed:', e);
      setVoiceAction(null);
    }
  }, [beePort, loadVoiceLib]);

  const activatePiperVoice = useCallback(async (voiceId: string) => {
    setVoiceAction(voiceId);
    try {
      const headers = await beeTtsJsonHeaders();
      const r = await fetch(`http://127.0.0.1:${beePort}/voices/activate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ voice_id: voiceId }),
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) {
        await loadVoiceLib();
        await fetchDiag();
      }
    } catch (e) {
      console.warn('[BeeStrip] voice activate failed:', e);
    }
    setVoiceAction(null);
  }, [beePort, loadVoiceLib, fetchDiag]);

  const setEdgeVoice = useCallback(async (voiceId: string) => {
    setVoiceAction(voiceId);
    try {
      const headers = await beeTtsJsonHeaders();
      const r = await fetch(`http://127.0.0.1:${beePort}/voices/set_edge_voice`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ voice: voiceId }),
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) {
        await loadVoiceLib();
        await fetchDiag();
      }
    } catch (e) {
      console.warn('[BeeStrip] set edge voice failed:', e);
    }
    setVoiceAction(null);
  }, [beePort, loadVoiceLib, fetchDiag]);

  const toggleVoiceLib = useCallback(() => {
    setShowVoiceLib(prev => {
      const next = !prev;
      if (next) { loadVoiceLib(); }
      return next;
    });
  }, [loadVoiceLib]);

  // Cleanup poll timer on unmount
  useEffect(() => {
    return () => { if (pollTimerRef.current) clearInterval(pollTimerRef.current); };
  }, []);

  // ── Mute ────────────────────────────────────────────────────────────────────
  const toggleMute = useCallback(() => {
    setIsMuted(prev => {
      const next = !prev;
      if (next) { window.speechSynthesis?.cancel(); setBeeState('muted'); }
      else       { setBeeState('idle'); }
      return next;
    });
  }, []);

  // ── Push-to-Talk helpers ────────────────────────────────────────────────────
  const stopListening = useCallback(() => {
    silenceStartRef.current = null; // clear patience window on explicit stop
    if (recognitionRef.current) {
      try { recognitionRef.current.abort(); } catch { /* ignore */ }
      recognitionRef.current = null;
    }
    setIsListening(false);
    setBeeState(prev => prev === 'listening' ? 'idle' : prev);
  }, []);

  const startPTT = useCallback(() => {
    // Toggle — if already listening, cancel
    if (isListening) { stopListening(); return; }

    const SR =
      (window as unknown as { SpeechRecognition?: typeof globalThis.SpeechRecognition }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: typeof globalThis.SpeechRecognition }).webkitSpeechRecognition;
    if (!SR) {
      console.warn('[DugBee] SpeechRecognition not available in this browser');
      setBeeState('alert');
      setIntentLabel('voice input unavailable');
      setResponseText(beeVoiceContract.asr.unavailableMessage);
      setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 5000);
      return;
    }

    // Ensure any stale instance is dead before creating a new one
    stopListening();

    const rec = new SR();
    rec.lang = 'en-US';
    rec.continuous = false;
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    // Local flag: this session ended because of no-speech (should restart, not stop).
    let noSpeechRestart = false;

    rec.onstart = () => { setIsListening(true); setBeeState('listening'); };

    rec.onresult = (event: SpeechRecognitionEvent) => {
      silenceStartRef.current = null;       // user spoke — reset silence tracking
      unansweredAgentTurnsRef.current = 0;  // user responded — reset session counter
      const text = event.results[0]?.[0]?.transcript?.trim() ?? '';
      if (text) {
        handleSubmit(text);
        // If conversation mode is on, schedule mic reopen AFTER DugBee finishes speaking.
        // The actual reopen fires in the beeState speaking→idle useEffect below.
        if (conversationModeRef.current) convPendingRef.current = true;
      }
      stopListening();
    };

    rec.onerror = (event: SpeechRecognitionErrorEvent) => {
      if (event.error === 'no-speech') {
        // Track cumulative silence. The Web Speech API fires this after ~5 s of
        // no audio — we restart transparently until 10 s of total silence passes.
        const now = Date.now();
        if (silenceStartRef.current === null) silenceStartRef.current = now;
        const silenceMs = now - silenceStartRef.current;

        if (silenceMs < silenceThresholdRef.current) {
          noSpeechRestart = true; // onend will trigger a fresh startPTT call
          return;                 // don't call stopListening()
        }

        // ≥ threshold ms of silence — fire conversation session state machine
        silenceStartRef.current = null;
        noSpeechRestart = false;

        if (conversationModeRef.current) {
          const turns = unansweredAgentTurnsRef.current;

          if (turns < 2) {
            // ── Patience phrase ───────────────────────────────────────────────
            // The user is thinking. Speak a scripted phrase (no API call) and
            // reopen the mic after TTS finishes so the conversation continues.
            const PATIENCE_PHRASES = [
              "Take your time, I'm still here.",
              "No rush — I'm listening when you're ready.",
              "Still here. Just let me know when you want to continue.",
            ];
            const phrase = PATIENCE_PHRASES[Math.floor(Math.random() * PATIENCE_PHRASES.length)];
            unansweredAgentTurnsRef.current += 1;
            convPendingRef.current = true; // mic reopens via speaking→idle effect
            stopListening();
            speakRef.current(phrase);      // async — state machine handles mic reopen
          } else {
            // ── Closing phrase ────────────────────────────────────────────────
            // Agent has spoken twice with no user response. Politely close
            // the session. User can push the mic button to start again.
            unansweredAgentTurnsRef.current = 0;
            convPendingRef.current = false; // mic stays closed after TTS
            stopListening();
            speakRef.current("I'll be here whenever you're ready to continue.");
          }
          return;
        }
      } else {
        console.warn('[DugBee PTT] error:', event.error);
        setBeeState('alert');
        setIntentLabel('voice input degraded');
        setResponseText(`${beeVoiceContract.asr.degradedMessage} (${event.error})`);
        setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 5000);
      }
      stopListening();
    };

    rec.onend = () => {
      recognitionRef.current = null;
      setIsListening(false);
      setBeeState(prev => prev === 'listening' ? 'idle' : prev);
      // Restart immediately if we got a no-speech (user is thinking — keep mic hot)
      if (noSpeechRestart && silenceStartRef.current !== null) {
        noSpeechRestart = false;
        setTimeout(() => {
          // Only restart if still within the patience window and not already listening
          if (silenceStartRef.current !== null) startPTTRef.current?.();
        }, 150);
      }
    };

    recognitionRef.current = rec;
    try { rec.start(); } catch (e) {
      console.warn('[DugBee PTT] start failed:', e);
      setBeeState('alert');
      setIntentLabel('voice input degraded');
      setResponseText(beeVoiceContract.asr.degradedMessage);
      setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle'), 5000);
      stopListening();
    }
  }, [isListening, isMuted, stopListening, handleSubmit]);

  // Keep ref current so the conv-mode auto-reopen can always call latest startPTT
  startPTTRef.current = startPTT;

  // ── Conversation mode: auto-reopen mic after TTS finishes speaking ──────────
  // Fires only when beeState transitions FROM 'speaking' → 'idle' with a pending
  // PTT result. Always sequential: TTS ends completely before mic opens.
  useEffect(() => {
    if (beeState === 'idle' && prevBeeStateRef.current === 'speaking' && convPendingRef.current) {
      convPendingRef.current = false;
      const t = setTimeout(() => {
        if (conversationModeRef.current) startPTTRef.current?.();
      }, 500);
      return () => clearTimeout(t);
    }
    prevBeeStateRef.current = beeState;
  }, [beeState]);

  // ── STOP ALL — interrupt TTS + listening + conversation mode ──────────────
  const stopAll = useCallback(() => {
    convPendingRef.current = false;          // cancel any pending conv-mode reopen
    unansweredAgentTurnsRef.current = 0;     // reset conversation session state
    stopListening();                         // also clears silenceStartRef
    if (ttsStopRef.current) { ttsStopRef.current(); ttsStopRef.current = null; }
    window.speechSynthesis?.cancel();
    setBeeState('idle');
    invoke('vc_stop_all').catch(() => {});
  }, [stopListening]);

  // ── History ─────────────────────────────────────────────────────────────────
  const toggleHistory = async () => {
    if (!showHistory) {
      try {
        const rows = await invoke<HistoryRow[]>('bee_get_history', {
          sessionId: sessionId.current, limit: 40,
        });
        setHistory(rows);
      } catch {}
    }
    setShowHistory(v => !v);
  };

  // ── Derived brain label — shown in indicator row + push-to-talk title ───────
  // `trigger` is the exact routing phrase shown inline so the user always
  // knows how to route by typed input or push-to-talk: "OK BitNet -", "OK Claude -", etc.
  const brainLabel = (() => {
    const id = activeBrainId;
    if (!id || id === 'dugbee_local') return null;  // null = DugBee-only mode
    if (id === 'bitnet')         return { icon: '⚡',  name: 'BitNet (local)', trigger: 'OK BitNet -',    isLocal: true };
    if (id === 'anthropic_api')  return { icon: '🎭', name: 'Claude',         trigger: 'OK Claude -',    isLocal: false };
    if (id === 'openai_api')     return { icon: '🤖', name: 'ChatGPT',        trigger: 'OK ChatGPT -',   isLocal: false };
    if (id === 'google_api')     return { icon: '🔮', name: 'Gemini',         trigger: 'OK Gemini -',    isLocal: false };
    if (id === 'deepseek_api')   return { icon: '🌊', name: 'DeepSeek',       trigger: 'OK DeepSeek -',  isLocal: false };
    if (id === 'groq_api')       return { icon: '⚡',  name: 'Groq',           trigger: 'OK Groq -',      isLocal: false };
    if (id === 'mistral_api')    return { icon: '🌬️', name: 'Mistral',        trigger: 'OK Mistral -',   isLocal: false };
    if (id === 'xai_api')        return { icon: '✦',  name: 'Grok',           trigger: 'OK Grok -',      isLocal: false };
    if (id === 'openrouter_api') return { icon: '🔀', name: 'OpenRouter',     trigger: 'OK OpenRouter -',isLocal: false };
    if (id.startsWith('ollama_')) {
      const model = id.slice('ollama_'.length).replace(/_/g, ':');
      return { icon: '🦙', name: `Ollama · ${model}`, trigger: 'OK Ollama -', isLocal: true };
    }
    // CLI bridge apps
    if (id === 'claude_cli')   return { icon: '🖥️', name: 'Claude CLI',  trigger: 'OK Claude -',    isLocal: false };
    if (id === 'chatgpt_cli')  return { icon: '🖥️', name: 'ChatGPT CLI', trigger: 'OK ChatGPT -',   isLocal: false };
    // Catalog API model (UUID) — show stored display name if available
    const storedLabel = (() => { try { return localStorage.getItem('bee_talk_to_label') ?? ''; } catch { return ''; } })();
    return { icon: '🤖', name: storedLabel || 'API Model', trigger: '', isLocal: false };
  })();

  // ── Derived ─────────────────────────────────────────────────────────────────
  const effectiveState: BeeState = isMuted ? 'muted' : beeState;
  const displayText =
    effectiveState === 'thinking' ? '' :
    effectiveState === 'muted'    ? t('bee.placeholder.muted', 'Muted — I can still see you.') :
    responseText                  || t('bee.placeholder', 'Ask Bee anything…');
  const responseClass = [
    'bee-response-text',
    !responseText && effectiveState !== 'muted' && effectiveState !== 'thinking' ? 'bee-response--idle' : '',
    effectiveState === 'alert' ? 'bee-response--alert' : '',
  ].filter(Boolean).join(' ');

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div
      className="bee-strip"
      ref={stripRef}
      style={{ height: stripHeight }}
      role="complementary"
      aria-label="Bee Bot assistant"
    >
      {/* ── Bottom drag handle — resize height ── */}
      <div
        className="bee-resize-h"
        onMouseDown={onHeightDragStart}
        title={t('bee.resize.height', 'Drag to resize Bee strip height')}
        aria-hidden="true"
      />

      {/* ── Floating bee — position:absolute, roams full strip width ── */}
      <div
        ref={floaterRef}
        className="bee-floater"
        style={{ transform: `translate(${HOME_X}px, ${homeYRef.current}px)` }}
        aria-hidden="true"
      >
        <div
          className={`bee-avatar-wrap bee-state--${effectiveState}`}
          onClick={() => inputRef.current?.focus()}
          title={t('bee.focus', 'Click to focus the Bee input')}
        >
          <img src={theBeeImg} alt="Bee Bot" className="bee-avatar-img" draggable={false} />
          <div className="bee-think-ring" aria-hidden="true" />
          <div className="bee-alert-dot"  aria-hidden="true" />
          <div className="bee-mute-badge" aria-hidden="true">🔕</div>
        </div>
      </div>

      {/* ── Response text — fills the strip ── */}
      <div className="bee-content">
        {effectiveState === 'thinking' ? (
          <div className="bee-thinking-row">
            <span className="bee-thinking-label">{t('bee.thinking', 'Thinking')}</span>
            <span className="bee-thinking-dots" aria-hidden="true">
              <span /><span /><span />
            </span>
          </div>
        ) : (
          <>
            {agentAttribution && responseText && (
              <div className="bee-attribution-badge">
                {agentAttribution === 'Claude' ? '🟣' : agentAttribution === 'ChatGPT' ? '🟢' : '🔵'} {agentAttribution} says
              </div>
            )}
            <div className={responseClass}>{displayText}</div>
            {intentLabel && <div className="bee-intent-badge">{intentLabel}</div>}
          </>
        )}
      </div>

      {/* ── Controls panel — right side, user-resizable width ── */}
      <div
        className="bee-controls"
        ref={controlsRef}
        style={{ width: ctrlWidth }}
      >
        {/* Left-edge width drag handle */}
        <div
          className="bee-resize-w"
          onMouseDown={onCtrlDragStart}
          title={t('bee.resize.width', 'Drag to resize Bee controls width')}
          aria-hidden="true"
        />

        <div className="bee-input-row">
          <div className="bee-input-wrap">
            <input
              ref={inputRef}
              className="bee-input"
              type="text"
              placeholder={brainLabel ? `Ask ${brainLabel.name} via DugBee…` : t('bee.placeholder', 'Ask DugBee…')}
              value={inputValue}
              onChange={e => setInputValue(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={effectiveState === 'thinking'}
              maxLength={400}
              aria-label="Ask Bee Bot"
            />
            <button
              className="bee-send-btn"
              onClick={handleSendClick}
              disabled={!inputValue.trim() || effectiveState === 'thinking'}
              title={t('bee.btn.ask', 'Ask')}
              aria-label="Send message to Bee"
            >›</button>
          </div>

          <div style={{ position: 'relative', flexShrink: 0 }}>
            <button
              className="bee-history-btn"
              onClick={toggleHistory}
              title={t('bee.btn.history', 'Conversation history')}
              aria-label="Bee Bot conversation history"
              aria-expanded={showHistory}
            >📜</button>
            {showHistory && (
              <div className="bee-history-drawer" ref={historyDrawerRef}>
                {history.length === 0 ? (
                  <div className="bee-history-empty">{t('bee.history.empty', 'No conversation yet this session.')}</div>
                ) : (
                  [...history].reverse().map(row => (
                    <div key={row.id} className="bee-history-item">
                      <div className={`bee-history-item__role${row.turn === 'user' ? ' bee-history-item__role--user' : ''}`}>
                        {row.turn === 'user' ? t('bee.history.you', 'You') : `🐝 ${t('bee.history.bee', 'Bee')}`}
                      </div>
                      <div className="bee-history-item__text">
                        {row.turn === 'user' ? row.input_text : row.response_text}
                      </div>
                      {row.intent && <div className="bee-history-item__meta">{row.intent}</div>}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <button
            className={`bee-mute-btn${isMuted ? ' bee-mute-btn--active' : ''}`}
            onClick={toggleMute}
            title={isMuted ? t('bee.mute.unmute', 'Unmute Bee') : t('bee.mute.mute', 'Mute Bee')}
            aria-label={isMuted ? t('bee.mute.unmute', 'Unmute Bee Bot') : t('bee.mute.mute', 'Mute Bee Bot')}
            aria-pressed={isMuted}
            style={{ flexShrink: 0 }}
          >{isMuted ? '🔕' : '🔔'}</button>

          {/* ── Push-to-Talk mic button ── */}
          <button
            className={`bee-ptt-btn${isListening ? ' bee-ptt-btn--active' : ''}`}
            onClick={startPTT}
            title={isListening
              ? 'Listening… click to cancel'
              : brainLabel
                ? `${beeVoiceContract.asr.statusLabel}: speak to ${brainLabel.name} via DugBee`
                : `${beeVoiceContract.asr.statusLabel}: speak to DugBee (built-in skills)`}
            aria-label={isListening ? 'Cancel voice input' : 'Push to talk'}
            aria-pressed={isListening}
            style={{ flexShrink: 0 }}
          >{isListening ? '🎙️' : '🎤'}</button>

          {/* ── Conversation mode toggle ── */}
          <button
            className={`bee-conv-btn${conversationMode ? ' bee-conv-btn--active' : ''}`}
            onClick={() => setConversationMode(v => {
              if (v) { convPendingRef.current = false; }
              return !v;
            })}
            title={conversationMode
              ? `${beeVoiceContract.conversation.shortHint}${brainLabel ? ` Active target: ${brainLabel.name}.` : ''} Click to stop.`
              : `${beeVoiceContract.conversation.shortHint}${brainLabel ? ` Target: ${brainLabel.name}.` : ''}`}
            aria-label={conversationMode ? 'Disable conversation mode' : 'Enable conversation mode'}
            aria-pressed={conversationMode}
            style={{ flexShrink: 0 }}
          >{conversationMode ? '💬' : '💬'}</button>

          {/* ── COE-5-4: Silence threshold selector ── */}
          {conversationMode && (
            <div
              style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}
              title="Silence patience window — how long DugBee waits before ending your turn"
            >
              {([800, 1500, 3000] as const).map(ms => (
                <button
                  key={ms}
                  onClick={() => setSilenceThresholdMs(ms)}
                  style={{
                    fontSize: 10, padding: '2px 5px', borderRadius: 4, cursor: 'pointer', lineHeight: 1.2,
                    background: silenceThresholdMs === ms ? 'rgba(99,102,241,0.35)' : 'rgba(255,255,255,0.07)',
                    color: silenceThresholdMs === ms ? '#a5b4fc' : '#64748b',
                    border: silenceThresholdMs === ms ? '1px solid rgba(99,102,241,0.5)' : '1px solid rgba(255,255,255,0.08)',
                    fontWeight: silenceThresholdMs === ms ? 700 : 400,
                  }}
                  title={`Silence timeout: ${ms === 800 ? '0.8s (fast)' : ms === 1500 ? '1.5s (default)' : '3s (patient)'}`}
                  aria-pressed={silenceThresholdMs === ms}
                >
                  {ms === 800 ? '0.8s' : ms === 1500 ? '1.5s' : '3s'}
                </button>
              ))}
            </div>
          )}

          {/* ── Voice Control Center button ── */}
          <button
            className={`bee-vcc-btn${showVCC ? ' bee-vcc-btn--active' : ''}`}
            onClick={(e) => { e.stopPropagation(); setShowVCC(v => !v); }}
            title="Voice Control Center — agents, panel mode, briefing queue"
            aria-label="Open Voice Control Center"
            aria-expanded={showVCC}
            style={{ flexShrink: 0 }}
          >🗣️</button>

          {/* ── Voice diagnostics button ── */}
          <div style={{ flexShrink: 0 }}>
            <button
              ref={diagBtnRef}
              className={`bee-diag-btn${showDiag ? ' bee-diag-btn--active' : ''}`}
              onClick={toggleDiag}
              title="Voice diagnostics — current engine, latency, fallback reason"
              aria-label="DugBee voice diagnostics"
              aria-expanded={showDiag}
            >📊</button>
            {showDiag && createPortal(
              <div
                className="bee-diag-panel"
                style={{
                  position: 'fixed',
                  top: diagPos.top,
                  left: diagPos.left,
                  zIndex: 999999,
                }}
              >
                <div className="bee-diag-header">
                  🎙️ Voice Diagnostics
                  <button className="bee-diag-refresh" onClick={fetchDiag} disabled={diagLoading || !!diagAction} title="Refresh">↻</button>
                </div>

                {/* ── Server controls ── */}
                <div className="bee-diag-controls">
                  <button
                    className="bee-diag-ctrl bee-diag-ctrl--start"
                    onClick={startBeeServer}
                    disabled={!!diagAction}
                    title={`Start bee_server.py on port ${beePort}`}
                  >{diagAction === 'starting' ? '…' : '▶ Start'}</button>
                  <button
                    className="bee-diag-ctrl bee-diag-ctrl--restart"
                    onClick={restartBeeServer}
                    disabled={!!diagAction}
                    title="Kill then restart bee_server.py"
                  >{diagAction === 'restarting' ? '…' : '↺ Restart'}</button>
                  <button
                    className="bee-diag-ctrl bee-diag-ctrl--kill"
                    onClick={killBeeServer}
                    disabled={!!diagAction}
                    title="Kill bee_server.py process"
                  >{diagAction === 'killing' ? '…' : '■ Kill'}</button>
                  <button
                    className="bee-diag-ctrl bee-diag-ctrl--test"
                    onClick={testBeeVoice}
                    disabled={!!diagAction}
                    title="Send a test phrase to the voice server"
                  >{diagAction === 'testing' ? '…' : '🔊 Test'}</button>
                </div>
                {diagAction && (
                  <div className="bee-diag-row" style={{ color: '#f6ad55', fontSize: '0.73rem' }}>
                    ⏳ {diagAction}…
                  </div>
                )}
                {diagError && !diagAction && (
                  <div className="bee-diag-row bee-diag-row--error" style={{ fontSize: '0.72rem' }}>
                    <span className="bee-diag-key">⚠ Error</span>
                    <span className="bee-diag-val bee-diag-val--err" style={{ wordBreak: 'break-all' }}>{diagError}</span>
                  </div>
                )}

                {diagLoading ? (
                  <div className="bee-diag-row">Loading…</div>
                ) : diagData ? (
                  <>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Sidecar</span>
                      <span className={`bee-diag-val bee-diag-val--${diagData.server === 'online' ? 'ok' : 'err'}`}>
                        {String(diagData.server ?? 'unknown')}
                      </span>
                    </div>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Active engine</span>
                      <span className="bee-diag-val">{String(diagData.last_engine_used || diagData.preferred_engine || '—')}</span>
                    </div>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Edge TTS</span>
                      <span className={`bee-diag-val bee-diag-val--${diagData.edge_tts_available ? 'ok' : 'err'}`}>
                        {diagData.edge_tts_available ? `✓ ${String(diagData.edge_voice || '')}` : '✗ not available'}
                      </span>
                    </div>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Piper (offline)</span>
                      <span className={`bee-diag-val bee-diag-val--${diagData.piper_ready ? 'ok' : 'warn'}`}>
                        {diagData.piper_ready ? '✓ ready' : '✗ not ready'}
                      </span>
                    </div>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Last latency</span>
                      <span className="bee-diag-val">{diagData.last_latency_ms ? `${Number(diagData.last_latency_ms).toFixed(0)} ms` : '—'}</span>
                    </div>
                    <div className="bee-diag-row">
                      <span className="bee-diag-key">Calls (edge/piper/web)</span>
                      <span className="bee-diag-val">{Number(diagData.edge_success_count ?? 0)}/{Number(diagData.piper_success_count ?? 0)}/{Number(diagData.web_fallback_count ?? 0)}</span>
                    </div>
                    {diagData.last_error && (
                      <div className="bee-diag-row bee-diag-row--error">
                        <span className="bee-diag-key">Last error</span>
                        <span className="bee-diag-val bee-diag-val--err" style={{ wordBreak: 'break-all' }}>{String(diagData.last_error)}</span>
                      </div>
                    )}
                    {diagData.last_fallback_reason && (
                      <div className="bee-diag-row bee-diag-row--warn">
                        <span className="bee-diag-key">Fallback reason</span>
                        <span className="bee-diag-val" style={{ wordBreak: 'break-all' }}>{String(diagData.last_fallback_reason)}</span>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="bee-diag-row bee-diag-val--err">Could not reach bee_server.py on port {beePort}</div>
                )}

                {/* ── Voice Library ── */}
                <button
                  className={`bee-voicelib-toggle${showVoiceLib ? ' bee-voicelib-toggle--open' : ''}`}
                  onClick={toggleVoiceLib}
                  title="Browse and download additional voices"
                >
                  🎤 Voice Library {showVoiceLib ? '▲' : '▼'}
                </button>

                {showVoiceLib && (
                  <div className="bee-voicelib">
                    {/* Tab bar */}
                    <div className="bee-voicelib-tabs">
                      <button
                        className={`bee-voicelib-tab${voiceLibTab === 'edge' ? ' bee-voicelib-tab--active' : ''}`}
                        onClick={() => setVoiceLibTab('edge')}
                      >☁ Edge Neural</button>
                      <button
                        className={`bee-voicelib-tab${voiceLibTab === 'piper' ? ' bee-voicelib-tab--active' : ''}`}
                        onClick={() => setVoiceLibTab('piper')}
                      >📴 Piper (Offline)</button>
                      <button className="bee-voicelib-refresh" onClick={loadVoiceLib} disabled={voiceLibLoading} title="Refresh voice list">↻</button>
                    </div>

                    {voiceLibLoading && <div className="bee-diag-row" style={{ fontSize: '0.72rem', color: '#a0aec0' }}>Loading…</div>}

                    {/* Edge voices tab */}
                    {voiceLibTab === 'edge' && !voiceLibLoading && (
                      <div className="bee-voicelib-list">
                        {edgeVoices.length === 0
                          ? <div className="bee-diag-row" style={{ fontSize: '0.72rem', color: '#fc8181' }}>Server offline — start the sidecar first</div>
                          : edgeVoices.map(v => (
                          <div key={v.id} className={`bee-voice-row${v.active ? ' bee-voice-row--active' : ''}`}>
                            <div className="bee-voice-info">
                              <span className="bee-voice-name">{v.name}</span>
                              <span className="bee-voice-meta">{v.lang} · {v.gender}</span>
                              <span className="bee-voice-desc">{v.style}</span>
                            </div>
                            <div className="bee-voice-actions">
                              {v.active
                                ? <span className="bee-voice-active-badge">✓ Active</span>
                                : <button
                                    className="bee-voice-use-btn"
                                    disabled={voiceAction === v.id}
                                    onClick={() => setEdgeVoice(v.id)}
                                  >{voiceAction === v.id ? '…' : 'Use'}</button>
                              }
                            </div>
                          </div>
                        ))}
                        <div style={{ fontSize: '0.67rem', color: '#718096', padding: '4px 2px', marginTop: 2 }}>
                          ☁ Edge voices require internet. No download needed.
                        </div>
                      </div>
                    )}

                    {/* Piper offline voices tab */}
                    {voiceLibTab === 'piper' && !voiceLibLoading && (
                      <div className="bee-voicelib-list">
                        {piperVoices.length === 0
                          ? <div className="bee-diag-row" style={{ fontSize: '0.72rem', color: '#fc8181' }}>Server offline — start the sidecar first</div>
                          : piperVoices.map(v => (
                          <div key={v.voice_id} className={`bee-voice-row${v.active ? ' bee-voice-row--active' : ''}`}>
                            <div className="bee-voice-info">
                              <span className="bee-voice-name">{v.name}</span>
                              <span className="bee-voice-meta">{v.lang} · {v.gender} · {v.size_mb} MB</span>
                              <span className="bee-voice-desc">{v.description}</span>
                              {/* Progress bar during download */}
                              {v.download_status === 'downloading' && v.download_progress != null && (
                                <div className="bee-voice-progress-bar">
                                  <div className="bee-voice-progress-fill" style={{ width: `${v.download_progress}%` }} />
                                  <span className="bee-voice-progress-label">{v.download_progress}%</span>
                                </div>
                              )}
                              {v.download_status === 'error' && (
                                <span style={{ fontSize: '0.67rem', color: '#fc8181' }}>✗ {v.download_error ?? 'Download failed'}</span>
                              )}
                            </div>
                            <div className="bee-voice-actions">
                              {v.active && v.downloaded
                                ? <span className="bee-voice-active-badge">✓ Active</span>
                                : v.downloaded
                                  ? <button
                                      className="bee-voice-use-btn"
                                      disabled={voiceAction === v.voice_id}
                                      onClick={() => activatePiperVoice(v.voice_id)}
                                    >{voiceAction === v.voice_id ? '…' : 'Use'}</button>
                                  : v.download_status === 'downloading'
                                    ? <span style={{ fontSize: '0.7rem', color: '#f6ad55' }}>↓ {v.download_progress ?? 0}%</span>
                                    : <button
                                        className="bee-voice-dl-btn"
                                        disabled={voiceAction === v.voice_id}
                                        onClick={() => startVoiceDownload(v.voice_id)}
                                      >{voiceAction === v.voice_id ? '…' : '↓ Download'}</button>
                              }
                            </div>
                          </div>
                        ))}
                        <div style={{ fontSize: '0.67rem', color: '#718096', padding: '4px 2px', marginTop: 2 }}>
                          📴 Piper voices work offline once downloaded.
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>,
              document.body
            )}
          </div>

        </div>

        {/* ── Brain routing indicator — separate row BELOW the input row ── */}
        <div className="bee-brain-row">
          {brainLabel ? (
            <>
              <span className="bee-brain-arrow">🐝 →</span>
              <span className="bee-brain-icon">{brainLabel.icon}</span>
              <span className="bee-brain-name">{brainLabel.name}</span>
              {/* Real status badge — pings the actual server for local brains */}
              {brainLabel.isLocal ? (
                brainServerLive === null
                  ? <span className="bee-brain-live bee-brain-live--checking">…</span>
                  : brainServerLive
                    ? <span className="bee-brain-live">LIVE</span>
                    : <span className="bee-brain-live bee-brain-live--offline">OFFLINE</span>
              ) : (
                <span className="bee-brain-live">LIVE</span>
              )}
              {brainLabel.trigger && (
                <span className="bee-brain-trigger" title={beeVoiceContract.wakeWord.shortHint}>
                  {brainLabel.trigger}
                </span>
              )}
            </>
          ) : (
            <>
              <span className="bee-brain-arrow">🐝</span>
              <span className="bee-brain-name bee-brain-name--local">Built-in skills only</span>
            </>
          )}
          {/* Voice log toggle — appears when log has entries */}
          {voiceLog.length > 0 && (
            <button
              className={`bee-log-toggle${showVoiceLog ? ' bee-log-toggle--open' : ''}`}
              onClick={() => setShowVoiceLog(v => !v)}
              title={showVoiceLog ? 'Hide voice chat log' : `Show voice chat log (${voiceLog.length} exchange${voiceLog.length !== 1 ? 's' : ''})`}
            >
              💬 {voiceLog.length}
            </button>
          )}
          {/* Clear log */}
          {voiceLog.length > 0 && (
            <button
              className="bee-log-clear"
              onClick={() => { setVoiceLog([]); setShowVoiceLog(false); }}
              title="Clear voice chat log"
            >✕</button>
          )}
        </div>
      </div>

      {/* ── Voice chat log — inline panel just below the bee strip ── */}
      {showVoiceLog && voiceLog.length > 0 && createPortal(
        <div
          className="bee-voice-log"
          role="log"
          aria-label="Voice chat log"
          style={{
            position: 'fixed',
            top: (stripRef.current?.getBoundingClientRect().bottom ?? 100) + 2,
            right: 0,
            left: (controlsRef.current?.getBoundingClientRect().left ?? window.innerWidth - 440),
            bottom: 'auto',
          }}
        >
          <div className="bee-voice-log__header">
            <span className="bee-voice-log__title">🐝 Voice Chat Log</span>
            <span className="bee-voice-log__hint">Say "OK Claude - question" to route by name</span>
            <button
              className="bee-voice-log__close"
              onClick={() => setShowVoiceLog(false)}
              title="Collapse log"
            >▲</button>
          </div>
          <div className="bee-voice-log__body">
            {voiceLog.map(ex => (
              <div key={ex.id} className="bee-vex">
                <div className="bee-vex__q">
                  <span className="bee-vex__role bee-vex__role--you">You</span>
                  <span className="bee-vex__text">{ex.userText}</span>
                  {/* Send to Chat — pre-fills Chat input + navigates */}
                  <button
                    className="bee-vex__send-to-chat"
                    title={`Take "${ex.userText}" to Chat workspace`}
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent('bee:prefill-chat', {
                        detail: { text: ex.userText, brainName: ex.brainName }
                      }));
                      window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'chat' }));
                    }}
                  >📋 Chat</button>
                </div>
                <div className="bee-vex__a">
                  <span className="bee-vex__role">
                    {ex.brainIcon} {ex.brainName}
                  </span>
                  <span className="bee-vex__text">{ex.answer}</span>
                </div>
              </div>
            ))}
          </div>
        </div>,
        document.body
      )}

      {/* ── Voice Control Center — slide-up panel above the bee strip ── */}
      {showVCC && createPortal(
        <VoiceControlCenter
          onClose={() => setShowVCC(false)}
          onStop={stopAll}
          onSendText={(text) => { handleSubmit(text); }}
          isSpeaking={beeState === 'speaking'}
          isListening={isListening}
          onStartListening={startPTT}
          isConversationMode={conversationMode}
        />,
        document.body
      )}
    </div>
  );
}
