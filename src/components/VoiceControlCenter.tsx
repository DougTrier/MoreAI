// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// VoiceControlCenter.tsx — DugBee Voice Control Center
// ======================================================
// The moderated room UI for the DugBee Voice Bridge.
//
// Architecture: You ↔ DugBee ↔ one agent or panel (two agents)
//
// Modes:
//   Push-to-Talk   — default, safest; browser SpeechRecognition when available
//   Conversation   — browser ASR stays armed until the user turns it off
//   Wake           — wake/address phrases while browser ASR is armed
//   Agent Mode     — one agent routes through DugBee's voice
//   Panel Mode     — two agents, DugBee moderates strict turn order
//   Briefing       — DugBee reads queued agent updates one at a time

import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { beeTtsJsonHeaders } from '../lib/beeTtsAuth';
import beeVoiceContract from '../lib/beeVoiceContract.json';
import { decodeOllamaTalkToId, isOllamaTalkToId } from '../lib/talkToModelIdentity';
import {
  COE_SPEECH_MODE_LABELS,
  COE_SPEECH_MODES,
  type CoeSpeechMode,
} from '../lib/coeVoiceDocumentContract';

const closingAudioContexts = new WeakSet<AudioContext>();

function closeAudioContextQuietly(ctx: AudioContext | null | undefined): void {
  if (!ctx || ctx.state === 'closed' || closingAudioContexts.has(ctx)) return;
  closingAudioContexts.add(ctx);
  try {
    void ctx.close()
      .catch(() => {})
      .finally(() => closingAudioContexts.delete(ctx));
  } catch {
    closingAudioContexts.delete(ctx);
  }
}

// ── Types (mirror voice_conductor.rs) ─────────────────────────────────────────

type VoiceMode =
  | 'push_to_talk'
  | 'conversation'
  | 'wake'
  | 'agent'
  | 'panel'
  | 'briefing';

interface BriefingEvent {
  id: string;
  agent_id: string;
  role: string;
  summary: string;
  detail_ref: string | null;
  priority: 'high' | 'normal' | 'low';
  action_needed: boolean;
  suggested_replies: string[];
  timestamp: string;
}

interface Participant {
  id: string;
  label: string;
  role: string;
  active: boolean;
  available: boolean;
}

interface ConductorState {
  mode: VoiceMode;
  active_agent: string | null;
  panel_agents: string[];
  panel_turn: number;
  is_speaking: boolean;
  is_listening: boolean;
  queue_depth: number;
  next_briefing: BriefingEvent | null;
  participants: Participant[];
  stop_flag: boolean;
}

// ── Props ─────────────────────────────────────────────────────────────────────

interface VoiceControlCenterProps {
  /** Called when user wants to speak a reply chip or typed command */
  onSendText: (text: string) => void;
  /** Called when emergency stop fires — parent should stop TTS */
  onStop: () => void;
  /** Whether DugBee is currently speaking (from parent TTS state) */
  isSpeaking: boolean;
  /** Whether mic is open (from parent STT state) */
  isListening: boolean;
  onClose: () => void;
  /** Trigger browser-ASR push-to-talk from inside VCC. */
  onStartListening?: () => void;
  /** Whether conversation mode is on (browser-ASR mic auto-reopens after TTS) */
  isConversationMode?: boolean;
  /** Browser-ASR wake/address phrase mode while the mic is armed. */
  onVoiceModeChange?: (mode: VoiceMode) => void;
  beeSessionId?: string;
  speechMode?: CoeSpeechMode;
  onSpeechModeChange?: (mode: CoeSpeechMode) => void;
  silenceThresholdMs?: number;
  onSilenceThresholdChange?: (ms: number) => void;
  ttsStartupStatus?: 'warming' | 'ready' | 'fallback';
  ttsEngineLabel?: string;
  diagnosticsOpen?: boolean;
  onOpenDiagnostics?: (anchorRect?: DOMRect) => void;
}

interface VoiceHistoryRow {
  id: number;
  session_id: string;
  turn: string;
  input_text: string;
  response_text: string;
  response_source: string;
  intent: string | null;
  created_at: string;
}

const PARTICIPANT_COLORS: Record<string, string> = {
  bee:     '#f59e0b',
  claude:  '#8b5cf6',
  chatgpt: '#10b981',
  local:   '#3b82f6',
  agent:   '#6b7280',
};
const VOICE_CONTROL_TOP_Z_INDEX = 2147483647;

// ── Component ─────────────────────────────────────────────────────────────────

export default function VoiceControlCenter({
  onSendText,
  onStop,
  isSpeaking,
  isListening,
  onClose,
  onStartListening,
  isConversationMode,
  onVoiceModeChange: _onVoiceModeChange,  // browser-ASR wake phrase mode hook
  beeSessionId,
  speechMode = 'normal',
  onSpeechModeChange,
  silenceThresholdMs = 1500,
  onSilenceThresholdChange,
  ttsStartupStatus = 'warming',
  ttsEngineLabel = 'DugBee Local TTS',
  diagnosticsOpen,
  onOpenDiagnostics,
}: VoiceControlCenterProps) {
  const [state, setState] = useState<ConductorState | null>(null);
  const [panelAgentA, setPanelAgentA] = useState('claude');
  const [panelAgentB, setPanelAgentB] = useState('chatgpt');
  const [showPanelSetup, setShowPanelSetup] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── D2: Shell Skills ──────────────────────────────────────────────────────
  interface ShellSkill {
    id: string;
    name: string;
    description: string;
    tier: number;
    command: string;
    requires_approval: boolean;
    reversible: boolean;
    enabled: boolean;
    platform: string;
    category: string;
    last_run_at: string | null;
    last_exit_code: number | null;
    last_output_snippet: string | null;
  }
  const [shellSkills, setShellSkills] = useState<ShellSkill[]>([]);
  const [shellSkillsLoaded, setShellSkillsLoaded] = useState(false);
  const [shellSkillCategory, setShellSkillCategory] = useState<string>('all');
  const [shellSkillRunning, setShellSkillRunning] = useState<string | null>(null);
  const [shellSkillLastResult, setShellSkillLastResult] = useState<string | null>(null);
  const [shellSkillPendingApprovalId, setShellSkillPendingApprovalId] = useState<string | null>(null);
  const [showShellSkills, setShowShellSkills] = useState(false);

  // ── D3: Briefing Bus history ──────────────────────────────────────────────
  interface BriefingHistoryEntry {
    id: string;
    agent_id: string;
    role: string;
    summary: string;
    detail: string | null;
    priority: string;
    action_needed: boolean;
    suggested_replies: string[];
    read_at: string | null;
    spoken_at: string | null;
    created_at: string;
  }
  const [briefingHistory, setBriefingHistory] = useState<BriefingHistoryEntry[]>([]);
  const [briefingUnread, setBriefingUnread] = useState(0);
  const [showBriefingHistory, setShowBriefingHistory] = useState(false);

  // ── D5: Work Assist ───────────────────────────────────────────────────────
  interface WorkAssistSession {
    id: string;
    category: string;
    status: string;
    gather_skills: string[];
    gather_output: string | null;
    analysis: string | null;
    repair_skill_id: string | null;
    repair_reasoning: string | null;
    repair_result: string | null;
    repair_success: boolean | null;
    created_at: string;
    completed_at: string | null;
  }
  const [workAssistSessions, setWorkAssistSessions] = useState<WorkAssistSession[]>([]);
  const [workAssistRunning, setWorkAssistRunning] = useState<string | null>(null); // category being diagnosed
  const [workAssistLastSession, setWorkAssistLastSession] = useState<WorkAssistSession | null>(null);
  const [showWorkAssist, setShowWorkAssist] = useState(false);

  // ── D6: Document Generation ───────────────────────────────────────────────
  interface DocDraft {
    id: string;
    topic: string;
    source_dir: string;
    files_read: string[];
    format: string;
    output_path: string | null;
    word_count: number | null;
    status: string;
    error_message: string | null;
    created_at: string;
    completed_at: string | null;
  }
  const [showDocGen, setShowDocGen] = useState(false);
  const [docGenTopic, setDocGenTopic] = useState('');
  const [docGenDir, setDocGenDir] = useState('');
  const [docGenFormat, setDocGenFormat] = useState<'md' | 'txt'>('md');
  const [docGenRunning, setDocGenRunning] = useState(false);
  const [docGenLastDraft, setDocGenLastDraft] = useState<DocDraft | null>(null);
  const [docGenHistory, setDocGenHistory] = useState<DocDraft[]>([]);

  // ── D7: Social Campaign Manager ───────────────────────────────────────────
  interface SocialCampaign {
    id: string;
    name: string;
    platform: string;
    topic_seed: string;
    target_audience: string | null;
    frequency_hours: number;
    max_posts: number;
    trust_level: string;
    max_words: number;
    posts_drafted: number;
    posts_published: number;
    status: string;
    created_at: string;
    next_post_at: string | null;
    completed_at: string | null;
  }
  interface CampaignPost {
    id: string;
    campaign_id: string;
    sequence_num: number;
    platform: string;
    topic_used: string;
    post_text: string;
    word_count: number | null;
    char_count: number | null;
    compliance_ok: boolean;
    compliance_notes: string | null;
    status: string;
    approved_by: string | null;
    approved_at: string | null;
    scheduled_for: string | null;
    posted_at: string | null;
    rejection_reason: string | null;
    created_at: string;
  }
  // ── D8: Meeting Conductor ─────────────────────────────────────────────────
  interface MeetingTurn {
    speaker: string;
    role: string;
    content: string;
    ts: string;
  }
  interface MeetingSession {
    id: string;
    objective: string;
    agents: string[];
    roles: Record<string, string>;
    transcript: MeetingTurn[];
    status: string;
    summary: string | null;
    summary_doc_path: string | null;
    turn_count: number;
    created_at: string;
    ended_at: string | null;
  }
  const [showMeeting, setShowMeeting] = useState(false);
  const [meetings, setMeetings] = useState<MeetingSession[]>([]);
  const [activeMeeting, setActiveMeeting] = useState<MeetingSession | null>(null);
  const [meetingObjective, setMeetingObjective] = useState('');
  const [meetingAgents, setMeetingAgents] = useState<string[]>(['claude', 'chatgpt']);
  const [meetingStarting, setMeetingStarting] = useState(false);
  const [meetingEnding, setMeetingEnding] = useState(false);

  // ── D9: Screen Observer ───────────────────────────────────────────────────
  interface ActiveWindow {
    process_name: string;
    window_title: string;
  }
  interface ScreenContext {
    active_window: ActiveWindow;
    app_name: string;
    playbook_id: string | null;
    dugbee_tip: string;
    can_help_with: string[];
    hard_blocked: string[];
    observe_mode: string;
  }
  const [showScreen, setShowScreen] = useState(false);
  const [screenCtx, setScreenCtx] = useState<ScreenContext | null>(null);
  const [screenLoading, setScreenLoading] = useState(false);
  const [screenQuestion, setScreenQuestion] = useState('');
  const [screenAnswer, setScreenAnswer] = useState('');
  const [screenAsking, setScreenAsking] = useState(false);

  // ── D10: Ambient Operational Intelligence ────────────────────────────────
  interface AmbientConfig {
    enabled: boolean;
    inject_screen: boolean;
    inject_meeting: boolean;
    inject_work_assist: boolean;
    inject_briefings: boolean;
  }
  interface ScreenContextSummary { app_name: string; window_title: string; playbook_id: string | null; observe_mode: string; }
  interface MeetingContextSummary { id: string; objective: string; agents: string[]; turn_count: number; status: string; }
  interface WorkAssistSummary { id: string; category: string; status: string; analysis: string | null; repair_success: boolean | null; created_at: string; }
  interface BriefingSummary { agent_id: string; role: string; summary: string; priority: string; action_needed: boolean; }
  interface AmbientContextPacket {
    config: AmbientConfig;
    screen: ScreenContextSummary | null;
    active_meeting: MeetingContextSummary | null;
    last_work_assist: WorkAssistSummary | null;
    unread_briefings: BriefingSummary[];
    unread_count: number;
  }
  // ── Audio Test Panel ─────────────────────────────────────────────────────
  const [showAudioTest, setShowAudioTest] = useState(false);
  const [audioTestMicStatus, setAudioTestMicStatus] = useState<'idle'|'testing'|'granted'|'denied'|'unavailable'>('idle');
  const [audioTestMicLevel, setAudioTestMicLevel] = useState(0);
  const [audioTestPeakLevel, setAudioTestPeakLevel] = useState(0);
  const [audioTestSpeakerStatus, setAudioTestSpeakerStatus] = useState<'idle'|'testing'|'ok'|'error'>('idle');
  const [audioTestMicDevice, setAudioTestMicDevice] = useState('');
  const [audioTestOutputDevice, setAudioTestOutputDevice] = useState('');
  const [audioTestMicDevices, setAudioTestMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioTestSelectedDeviceId, setAudioTestSelectedDeviceId] = useState('');
  const audioTestStreamRef = useRef<MediaStream | null>(null);
  const audioTestAnalyserRef = useRef<AnalyserNode | null>(null);
  const audioTestRafRef = useRef<number | null>(null);
  const audioTestCtxRef = useRef<AudioContext | null>(null);
  const audioTestCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const micTestTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Speech Recognition Test removed — Web Speech API crashes WebView2 renderer.

  // keepResult=true → leave status as 'granted' so result card shows
  // keepResult=false (default) → reset to 'idle' (used when toggling panel closed)
  const stopMicTest = (keepResult = false) => {
    if (micTestTimeoutRef.current) { clearTimeout(micTestTimeoutRef.current); micTestTimeoutRef.current = null; }
    if (audioTestRafRef.current) { cancelAnimationFrame(audioTestRafRef.current); audioTestRafRef.current = null; }
    if (audioTestStreamRef.current) { audioTestStreamRef.current.getTracks().forEach(t => t.stop()); audioTestStreamRef.current = null; }
    if (audioTestCtxRef.current) { closeAudioContextQuietly(audioTestCtxRef.current); audioTestCtxRef.current = null; }
    audioTestAnalyserRef.current = null;
    setAudioTestMicLevel(0);
    if (!keepResult) { setAudioTestMicStatus('idle'); setAudioTestPeakLevel(0); }
    else { setAudioTestMicStatus('granted'); }
  };

  const runMicTest = async () => {
    stopMicTest(false);
    setAudioTestPeakLevel(0);
    setAudioTestMicStatus('testing');
    try {
      // Use explicitly selected device if the user picked one
      const constraints: MediaStreamConstraints = {
        audio: audioTestSelectedDeviceId
          ? { deviceId: { exact: audioTestSelectedDeviceId } }
          : true,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      audioTestStreamRef.current = stream;
      const track = stream.getAudioTracks()[0];
      setAudioTestMicDevice(track?.label || 'Default microphone');
      // Enumerate outputs for display
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const out = allDevices.find(d => d.kind === 'audiooutput');
      setAudioTestOutputDevice(out?.label || 'Default speaker');
      // AudioContext — higher fftSize for better spectrum resolution
      const ctx = new AudioContext();
      audioTestCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.75;
      src.connect(analyser);
      audioTestAnalyserRef.current = analyser;
      const freqData = new Uint8Array(analyser.frequencyBinCount);  // 1024 bins
      const timeData = new Uint8Array(analyser.fftSize);             // 2048 samples
      const tick = () => {
        if (!audioTestAnalyserRef.current) return;
        // RMS level from time-domain (accurate for level metering, works for any mic)
        audioTestAnalyserRef.current.getByteTimeDomainData(timeData);
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          const v = (timeData[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        const level = Math.min(100, rms * 500);
        setAudioTestMicLevel(level);
        setAudioTestPeakLevel(prev => Math.max(prev, level));
        // Draw spectrum on canvas
        const canvas = audioTestCanvasRef.current;
        if (canvas) {
          audioTestAnalyserRef.current.getByteFrequencyData(freqData);
          const c = canvas.getContext('2d');
          if (c) {
            const W = canvas.width;
            const H = canvas.height;
            c.fillStyle = '#0d1117';
            c.fillRect(0, 0, W, H);
            const bars = 48;
            const bw = W / bars;
            const step = Math.floor(freqData.length / bars);
            for (let i = 0; i < bars; i++) {
              // Average bins in this bar range for smoother look
              let sum = 0;
              for (let j = 0; j < step; j++) sum += freqData[i * step + j];
              const v = (sum / step) / 255;
              const bh = v * H;
              // Hue: 120=green (quiet) → 60=yellow → 0=red (loud)
              const hue = v < 0.5 ? 120 : v < 0.75 ? 60 : 0;
              c.fillStyle = `hsl(${hue},85%,52%)`;
              c.fillRect(i * bw + 1, H - bh, bw - 2, Math.max(bh, 1));
            }
            // Current level peak line
            if (level > 1) {
              const peakY = H - (level / 100) * H;
              c.fillStyle = '#22c55e88';
              c.fillRect(0, peakY, W, 1);
            }
          }
        }
        audioTestRafRef.current = requestAnimationFrame(tick);
      };
      audioTestRafRef.current = requestAnimationFrame(tick);
      // Auto-stop after 30 seconds
      micTestTimeoutRef.current = setTimeout(() => stopMicTest(true), 30_000);
    } catch (err) {
      const msg = String(err);
      if (msg.includes('NotFound') || msg.includes('NotReadable')) {
        setAudioTestMicStatus('unavailable');
      } else {
        setAudioTestMicStatus('denied');
      }
    }
  };

  const runSpeakerTest = async () => {
    setAudioTestSpeakerStatus('testing');
    try {
      const port = await invoke<number>('bee_tts_port');
      const headers = await beeTtsJsonHeaders();
      const resp = await fetch(`http://127.0.0.1:${port}/speak`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: 'DugBee speaker test. If you can hear this, your audio output is working.' }),
      });
      if (!resp.ok) throw new Error('speak failed');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => { URL.revokeObjectURL(url); setAudioTestSpeakerStatus('ok'); };
      audio.onerror = () => { setAudioTestSpeakerStatus('error'); };
      await audio.play();
    } catch {
      setAudioTestSpeakerStatus('error');
    }
  };

  // stopSpeechTest / runSpeechTest removed — Web Speech API crashes WebView2.

  const [showConversationHistory, setShowConversationHistory] = useState(false);
  const [conversationHistory, setConversationHistory] = useState<VoiceHistoryRow[]>([]);
  const [conversationHistoryLoading, setConversationHistoryLoading] = useState(false);

  const loadConversationHistory = useCallback(async () => {
    if (!beeSessionId) {
      setConversationHistory([]);
      return;
    }
    setConversationHistoryLoading(true);
    try {
      const rows = await invoke<VoiceHistoryRow[]>('bee_get_history', {
        sessionId: beeSessionId,
        limit: 40,
      });
      setConversationHistory(rows);
    } catch {
      setConversationHistory([]);
    } finally {
      setConversationHistoryLoading(false);
    }
  }, [beeSessionId]);

  const toggleConversationHistory = useCallback(() => {
    setShowConversationHistory(prev => {
      const next = !prev;
      if (next) void loadConversationHistory();
      return next;
    });
  }, [loadConversationHistory]);

  const [showAmbient, setShowAmbient] = useState(false);
  const [ambientPacket, setAmbientPacket] = useState<AmbientContextPacket | null>(null);
  const [ambientSituation, setAmbientSituation] = useState('');
  const [ambientSituationLoading, setAmbientSituationLoading] = useState(false);
  const [ambientConfigLoading, setAmbientConfigLoading] = useState(false);

  const [showCampaigns, setShowCampaigns] = useState(false);
  const [campaigns, setCampaigns] = useState<SocialCampaign[]>([]);
  const [selectedCampaign, setSelectedCampaign] = useState<SocialCampaign | null>(null);
  const [campaignPosts, setCampaignPosts] = useState<CampaignPost[]>([]);
  const [campaignDrafting, setCampaignDrafting] = useState(false);
  const [showNewCampaign, setShowNewCampaign] = useState(false);
  const [newCampName, setNewCampName] = useState('');
  const [newCampPlatform, setNewCampPlatform] = useState<'linkedin' | 'twitter' | 'reddit'>('linkedin');
  const [newCampTopic, setNewCampTopic] = useState('');
  const [newCampFreq, setNewCampFreq] = useState(4);
  const [newCampMaxPosts, setNewCampMaxPosts] = useState(10);
  const [newCampTrust, setNewCampTrust] = useState<'draft_only' | 'assisted' | 'trusted' | 'autonomous'>('draft_only');
  const [newCampMaxWords, setNewCampMaxWords] = useState(50);

  // ── D-B2: Brain availability discovery ───────────────────────────────────
  interface BrainAvailability {
    id: string;
    label: string;
    icon: string;
    available: boolean;
    escalation_class: 'local' | 'bridge' | 'api';
    cost_class: 'free' | 'subscription' | 'metered';
    reliability: 'high' | 'medium_high' | 'medium' | 'low';
    privacy: 'local' | 'managed' | 'public';
    latency: 'very_fast' | 'fast' | 'medium' | 'slow';
    capability_score: number;
    requires_approval: boolean;
    status_note: string;
    score: number;
  }

  // ── DugBee Brain state ────────────────────────────────────────────────────
  interface BrainState {
    config: {
      default_brain: { type: string; model?: string };
      auto_escalate: boolean;
      confidence_threshold: number;
      soft_session_turns: number;
      soft_session_secs: number;
      specialization_enabled: boolean;
    };
    session: {
      brain: { type: string; model?: string };
      turn_count: number;
      hard: boolean;
      label: string;
    } | null;
    session_active: boolean;
    session_expires_in_secs: number | null;
    // Handoff fields
    handoff_state: 'local_active' | 'handoff_pending' | 'premium_active' | 'returning_to_local';
    handoff_proposal: {
      handoff_id: string;
      suggested_to: { type: string; model?: string };
      reason: string;
      user_question: string;
      session_summary: string;
      estimated_cost_usd: number;
      expires_in_secs: number;
    } | null;
    premium_cost_estimate: number;
    premium_session_elapsed_secs: number;
  }
  const [brainState, setBrainState] = useState<BrainState | null>(null);
  const [selectedBrain, setSelectedBrain] = useState<string>('none');
  const [handoffCountdown, setHandoffCountdown] = useState(30);
  const [discoveredBrains, setDiscoveredBrains] = useState<BrainAvailability[]>([]);
  const [discovering, setDiscovering] = useState(false);

  const refreshBrainState = useCallback(async () => {
    try {
      const bs = await invoke<BrainState>('dugbee_brain_get_full_state');
      setBrainState(bs);
      // Sync selectedBrain from config
      const t = bs.config.default_brain.type;
      if (t === 'None') setSelectedBrain('none');
      else if (t === 'BitNet') setSelectedBrain('bitnet');
      else if (t === 'Ollama') setSelectedBrain('ollama');
      else if (t === 'Anthropic') setSelectedBrain('claude');
      else if (t === 'OpenAI') setSelectedBrain('chatgpt');
      else if (t === 'DesktopBridge') {
        const b = bs.config.default_brain as { type: string; app?: string };
        setSelectedBrain(b.app ?? 'none');
      }
    } catch { /* ignore */ }
  }, []);

  const discoverBrains = useCallback(async () => {
    setDiscovering(true);
    try {
      const brains = await invoke<BrainAvailability[]>('dugbee_discover_brains');
      setDiscoveredBrains(brains);
    } catch { /* ignore */ } finally {
      setDiscovering(false);
    }
  }, []);

  const setBrain = useCallback(async (brainId: string) => {
    setSelectedBrain(brainId);
    let brain: unknown;
    if (brainId === 'none') {
      brain = { type: 'None' };
    } else if (brainId === 'bitnet') {
      brain = { type: 'BitNet', model: 'phi4-mini-1bit' };
    } else if (isOllamaTalkToId(brainId)) {
      // Discovered Ollama model — extract model name from id
      const model = decodeOllamaTalkToId(brainId) ?? brainId;
      brain = { type: 'Ollama', model };
    } else if (brainId === 'anthropic_api' || brainId === 'claude') {
      brain = { type: 'Anthropic', model: 'claude-sonnet-4-6' };
    } else if (brainId === 'openai_api' || brainId === 'chatgpt') {
      brain = { type: 'OpenAI', model: 'gpt-4o' };
    } else if (brainId === 'claude_cli' || brainId === 'cursor' || brainId === 'antigravity'
               || brainId === 'copilot_appx' || brainId === 'gemini_desktop') {
      brain = { type: 'DesktopBridge', app: brainId };
    } else {
      brain = { type: 'None' };
    }
    await invoke('dugbee_brain_set_default', { brain }).catch(() => {});
    await refreshBrainState();
  }, [refreshBrainState]);

  const releaseBrain = useCallback(async () => {
    await invoke('dugbee_brain_release_session').catch(() => {});
    await refreshBrainState();
  }, [refreshBrainState]);

  const toggleAutoEscalate = useCallback(async (enabled: boolean) => {
    await invoke('dugbee_brain_set_auto_escalate', { enabled, threshold: null }).catch(() => {});
    await refreshBrainState();
  }, [refreshBrainState]);

  // D2: Shell skill helpers
  const loadShellSkills = useCallback(async () => {
    try {
      const skills = await invoke<ShellSkill[]>('shell_skill_list');
      setShellSkills(skills);
      setShellSkillsLoaded(true);
    } catch { /* ignore */ }
  }, []);

  const quickRunSkill = useCallback(async (skillId: string, requiresApproval: boolean) => {
    if (requiresApproval) {
      // Tier-2: registry stores a one-time pending approval permit.
      // The approval prompt goes through bee_get_response voice flow; just surface it here too
      try {
        await invoke('shell_skill_invoke', { id: skillId });
      } catch (e: unknown) {
        const msg = typeof e === 'string' ? e : 'Approval required';
        const approvalId = msg.match(/^(?:APPROVAL_REQUIRED|HARD_GATE_REQUIRED):([^:]+):/)?.[1] ?? null;
        setShellSkillPendingApprovalId(approvalId);
        setShellSkillLastResult(approvalId
          ? `⏳ Waiting for approval: say "yes" or click Approve`
          : `⚠️ ${msg}`);
      }
      return;
    }
    setShellSkillPendingApprovalId(null);
    setShellSkillRunning(skillId);
    setShellSkillLastResult(null);
    try {
      const result = await invoke<{ spoken_summary: string; success: boolean; exit_code: number }>(
        'shell_skill_invoke', { id: skillId }
      );
      setShellSkillLastResult(`${result.success ? '✅' : '⚠️'} ${result.spoken_summary}`);
    } catch (e: unknown) {
      const msg = typeof e === 'string' ? e : 'Execution failed';
      setShellSkillLastResult(`❌ ${msg}`);
    } finally {
      setShellSkillRunning(null);
    }
  }, []);

  // D3: Briefing bus history helpers
  const loadBriefingHistory = useCallback(async () => {
    try {
      const entries = await invoke<BriefingHistoryEntry[]>('briefing_list', { limit: 30 });
      setBriefingHistory(entries);
      const count = await invoke<number>('briefing_unread_count');
      setBriefingUnread(count);
    } catch { /* ignore */ }
  }, []);

  const acknowledgeBriefing = useCallback(async (id: string) => {
    await invoke('briefing_acknowledge', { id }).catch(() => {});
    loadBriefingHistory();
  }, [loadBriefingHistory]);

  const clearReadBriefings = useCallback(async () => {
    await invoke('briefing_clear_read', { days: 7 }).catch(() => {});
    loadBriefingHistory();
  }, [loadBriefingHistory]);

  // D5: Work Assist helpers
  const loadWorkAssistSessions = useCallback(async () => {
    try {
      const sessions = await invoke<WorkAssistSession[]>('work_assist_list', { limit: 10 });
      setWorkAssistSessions(sessions);
    } catch { /* ignore */ }
  }, []);

  const startWorkAssist = useCallback(async (category: string) => {
    setWorkAssistRunning(category);
    setWorkAssistLastSession(null);
    try {
      const session = await invoke<WorkAssistSession>('work_assist_start', { category });
      setWorkAssistLastSession(session);
      setWorkAssistSessions(prev => [session, ...prev.slice(0, 9)]);
    } catch (e: unknown) {
      const msg = typeof e === 'string' ? e : 'Diagnostic failed';
      setWorkAssistLastSession({
        id: 'error', category, status: 'failed',
        gather_skills: [], gather_output: null,
        analysis: `Error: ${msg}`,
        repair_skill_id: null, repair_reasoning: null,
        repair_result: null, repair_success: null,
        created_at: new Date().toISOString(), completed_at: null,
      });
    } finally {
      setWorkAssistRunning(null);
    }
  }, []);

  const approveWorkAssist = useCallback(async (sessionId: string) => {
    try {
      const updated = await invoke<WorkAssistSession>('work_assist_approve', { sessionId });
      setWorkAssistLastSession(updated);
      setWorkAssistSessions(prev => prev.map(s => s.id === updated.id ? updated : s));
    } catch (e: unknown) {
      const msg = typeof e === 'string' ? e : 'Approval failed';
      alert(`Work Assist approve failed: ${msg}`);
    }
  }, []);

  const dismissWorkAssist = useCallback(async (sessionId: string) => {
    await invoke('work_assist_dismiss', { sessionId }).catch(() => {});
    setWorkAssistSessions(prev => prev.map(s => s.id === sessionId ? { ...s, status: 'done' } : s));
    if (workAssistLastSession?.id === sessionId) {
      setWorkAssistLastSession(prev => prev ? { ...prev, status: 'done' } : prev);
    }
  }, [workAssistLastSession]);

  // D6: Document Generation callbacks
  const loadDocGenHistory = useCallback(async () => {
    try {
      const drafts = await invoke<DocDraft[]>('doc_gen_list', { limit: 10 });
      setDocGenHistory(drafts);
    } catch { /* ignore */ }
  }, []);

  const runDocGen = useCallback(async () => {
    if (!docGenTopic.trim()) { alert('Please enter a topic.'); return; }
    if (!docGenDir.trim()) { alert('Please enter a source directory.'); return; }
    setDocGenRunning(true);
    setDocGenLastDraft(null);
    try {
      const draft = await invoke<DocDraft>('doc_gen_start', {
        topic: docGenTopic.trim(),
        sourceDir: docGenDir.trim(),
        format: docGenFormat,
      });
      setDocGenLastDraft(draft);
      setDocGenHistory(prev => [draft, ...prev.slice(0, 9)]);
    } catch (e: unknown) {
      const msg = typeof e === 'string' ? e : 'Document generation failed';
      setDocGenLastDraft({
        id: 'error', topic: docGenTopic, source_dir: docGenDir,
        files_read: [], format: docGenFormat,
        output_path: null, word_count: null,
        status: 'failed', error_message: msg,
        created_at: new Date().toISOString(), completed_at: null,
      });
    } finally {
      setDocGenRunning(false);
    }
  }, [docGenTopic, docGenDir, docGenFormat]);

  const openDraft = useCallback(async (draftId: string) => {
    await invoke('doc_gen_open', { draftId }).catch((e: unknown) => {
      alert(typeof e === 'string' ? e : 'Could not open file');
    });
  }, []);

  // D8: Meeting Conductor callbacks
  const loadMeetings = useCallback(async () => {
    try {
      const list = await invoke<MeetingSession[]>('meeting_list', { limit: 10 });
      setMeetings(list);
      const active = list.find(m => m.status === 'active');
      if (active) setActiveMeeting(active);
    } catch { /* ignore */ }
  }, []);

  const startMeeting = useCallback(async () => {
    if (!meetingObjective.trim()) { alert('Please enter a meeting objective.'); return; }
    if (meetingAgents.length === 0) { alert('Please select at least one agent.'); return; }
    setMeetingStarting(true);
    try {
      const session = await invoke<MeetingSession>('meeting_start', {
        input: {
          objective: meetingObjective.trim(),
          agents: meetingAgents,
          roles: null,
          open_apps: null,
        },
      });
      setActiveMeeting(session);
      setMeetings(prev => [session, ...prev]);
      setMeetingObjective('');
    } catch (e: unknown) {
      alert(typeof e === 'string' ? e : 'Failed to start meeting');
    } finally {
      setMeetingStarting(false);
    }
  }, [meetingObjective, meetingAgents]);

  const endMeeting = useCallback(async (sessionId: string) => {
    setMeetingEnding(true);
    try {
      const ended = await invoke<MeetingSession>('meeting_end', { sessionId });
      setActiveMeeting(null);
      setMeetings(prev => prev.map(m => m.id === ended.id ? ended : m));
    } catch (e: unknown) {
      alert(typeof e === 'string' ? e : 'Failed to end meeting');
    } finally {
      setMeetingEnding(false);
    }
  }, []);

  // D10: Ambient Context callbacks
  const loadAmbientPacket = useCallback(async () => {
    try {
      const pkt = await invoke<AmbientContextPacket>('ambient_get_context_packet');
      setAmbientPacket(pkt);
    } catch { /* ignore */ }
  }, []);

  const toggleAmbientFlag = useCallback(async (field: keyof AmbientConfig, value: boolean) => {
    setAmbientConfigLoading(true);
    try {
      await invoke<AmbientConfig>('ambient_update_config', { input: { [field]: value } });
      await loadAmbientPacket();
    } catch { /* ignore */ }
    finally { setAmbientConfigLoading(false); }
  }, [loadAmbientPacket]);

  const catchMeUp = useCallback(async () => {
    setAmbientSituationLoading(true);
    setAmbientSituation('');
    try {
      const summary = await invoke<string>('ambient_get_situation');
      setAmbientSituation(summary);
      // Refresh the packet too so context cards update
      await loadAmbientPacket();
    } catch (e: unknown) {
      setAmbientSituation(typeof e === 'string' ? e : 'Could not get situation summary');
    } finally {
      setAmbientSituationLoading(false);
    }
  }, [loadAmbientPacket]);

  // D9: Screen Observer callbacks
  const refreshScreenContext = useCallback(async () => {
    setScreenLoading(true);
    setScreenAnswer('');
    try {
      const ctx = await invoke<ScreenContext>('screen_get_context');
      setScreenCtx(ctx);
    } catch { /* ignore */ }
    finally { setScreenLoading(false); }
  }, []);

  const setObserveMode = useCallback(async (mode: string) => {
    try {
      await invoke<string>('screen_set_mode', { mode });
      // Refresh to get updated mode
      const ctx = await invoke<ScreenContext>('screen_get_context');
      setScreenCtx(ctx);
    } catch { /* ignore */ }
  }, []);

  const askAboutScreen = useCallback(async () => {
    if (!screenQuestion.trim()) return;
    setScreenAsking(true);
    setScreenAnswer('');
    try {
      const answer = await invoke<string>('screen_ask_about', { question: screenQuestion.trim() });
      setScreenAnswer(answer);
    } catch (e: unknown) {
      setScreenAnswer(typeof e === 'string' ? e : 'Could not get answer');
    } finally {
      setScreenAsking(false);
    }
  }, [screenQuestion]);

  // D7: Campaign Manager callbacks
  const loadCampaigns = useCallback(async () => {
    try {
      const list = await invoke<SocialCampaign[]>('campaign_list', { limit: 20 });
      setCampaigns(list);
    } catch { /* ignore */ }
  }, []);

  const loadCampaignPosts = useCallback(async (campaignId: string) => {
    try {
      const posts = await invoke<CampaignPost[]>('campaign_post_list', { campaignId, limit: 10 });
      setCampaignPosts(posts);
    } catch { /* ignore */ }
  }, []);

  const createCampaign = useCallback(async () => {
    if (!newCampName.trim() || !newCampTopic.trim()) {
      alert('Please enter a campaign name and topic.');
      return;
    }
    try {
      const camp = await invoke<SocialCampaign>('campaign_create', {
        input: {
          name: newCampName.trim(),
          platform: newCampPlatform,
          topic_seed: newCampTopic.trim(),
          frequency_hours: newCampFreq,
          max_posts: newCampMaxPosts,
          trust_level: newCampTrust,
          max_words: newCampMaxWords,
        },
      });
      setCampaigns(prev => [camp, ...prev]);
      setSelectedCampaign(camp);
      setShowNewCampaign(false);
      setNewCampName(''); setNewCampTopic('');
    } catch (e: unknown) {
      alert(typeof e === 'string' ? e : 'Create campaign failed');
    }
  }, [newCampName, newCampPlatform, newCampTopic, newCampFreq, newCampMaxPosts, newCampTrust, newCampMaxWords]);

  const draftNextPost = useCallback(async (campaignId: string) => {
    setCampaignDrafting(true);
    try {
      await invoke<CampaignPost>('campaign_draft_next', { campaignId });
      await loadCampaignPosts(campaignId);
      await loadCampaigns();
    } catch (e: unknown) {
      alert(typeof e === 'string' ? e : 'Draft failed');
    } finally {
      setCampaignDrafting(false);
    }
  }, [loadCampaignPosts, loadCampaigns]);

  const approvePost = useCallback(async (postId: string, campaignId: string) => {
    try {
      await invoke('campaign_post_approve', { postId });
      await loadCampaignPosts(campaignId);
    } catch (e: unknown) {
      alert(typeof e === 'string' ? e : 'Approve failed');
    }
  }, [loadCampaignPosts]);

  const rejectPost = useCallback(async (postId: string, campaignId: string) => {
    await invoke('campaign_post_reject', { postId, reason: null }).catch(() => {});
    await loadCampaignPosts(campaignId);
  }, [loadCampaignPosts]);

  const approveAndRunPending = useCallback(async () => {
    if (!shellSkillPendingApprovalId) {
      setShellSkillLastResult('❌ No pending approval');
      return;
    }
    setShellSkillRunning('pending');
    setShellSkillLastResult(null);
    try {
      const result = await invoke<{ spoken_summary: string; success: boolean }>(
        'shell_skill_invoke_pending', { approvalId: shellSkillPendingApprovalId }
      );
      setShellSkillLastResult(`${result.success ? '✅' : '⚠️'} ${result.spoken_summary}`);
    } catch (e: unknown) {
      const msg = typeof e === 'string' ? e : 'No pending approval';
      setShellSkillLastResult(`❌ ${msg}`);
    } finally {
      setShellSkillPendingApprovalId(null);
      setShellSkillRunning(null);
    }
  }, [shellSkillPendingApprovalId]);

  // Poll conductor state every 1.5 s
  const refreshState = useCallback(async () => {
    try {
      const s = await invoke<ConductorState>('vc_get_state');
      setState(s);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    refreshState();
    refreshBrainState();
    // Run discovery once on open (not on every poll — it's expensive)
    discoverBrains();
    pollRef.current = setInterval(() => { refreshState(); refreshBrainState(); }, 1500);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [refreshState, refreshBrainState, discoverBrains]);

  // ── Unmount cleanup — stop ALL audio resources when VCC panel closes ─────────
  // CRITICAL: Without this, orphaned MediaStream + AnalyserNode + RAF loops
  // continue running invisibly, conflicting with TTS/SpeechRecognition and
  // crashing the WebView2 renderer.
  useEffect(() => {
    return () => {
      // Clear all pending timeouts
      if (micTestTimeoutRef.current) { clearTimeout(micTestTimeoutRef.current); micTestTimeoutRef.current = null; }
      // Stop mic test stream
      if (audioTestStreamRef.current) {
        try {
          audioTestStreamRef.current.getTracks().forEach(t => t.stop());
        } catch { /* ignore */ }
        audioTestStreamRef.current = null;
      }
      // Cancel mic level RAF loop
      if (audioTestRafRef.current) {
        cancelAnimationFrame(audioTestRafRef.current);
        audioTestRafRef.current = null;
      }
      // Close AudioContext (stored separately so it's always reachable)
      if (audioTestCtxRef.current) {
        closeAudioContextQuietly(audioTestCtxRef.current);
        audioTestCtxRef.current = null;
      }
      audioTestAnalyserRef.current = null;
      // (speech recognition cleanup removed with SpeechRecognition)
    };
  }, []);

  // Handoff countdown timer — ticks down from 30 when a proposal is pending
  useEffect(() => {
    if (brainState?.handoff_state !== 'handoff_pending') {
      setHandoffCountdown(30);
      return;
    }
    setHandoffCountdown(brainState.handoff_proposal?.expires_in_secs ?? 30);
    const timer = setInterval(() => {
      setHandoffCountdown(prev => {
        if (prev <= 1) {
          clearInterval(timer);
          // Auto-decline when countdown hits 0
          invoke('dugbee_brain_decline_handoff').catch(() => {});
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [brainState?.handoff_state, brainState?.handoff_proposal?.expires_in_secs]);

  // Sync speaking/listening state to conductor
  useEffect(() => {
    invoke('vc_set_speaking', { isSpeaking }).catch(() => {});
  }, [isSpeaking]);

  useEffect(() => {
    invoke('vc_set_listening', { isListening }).catch(() => {});
  }, [isListening]);

  // Enumerate mic devices when Audio Test panel expands
  useEffect(() => {
    if (!showAudioTest) return;
    navigator.mediaDevices.enumerateDevices().then(devices => {
      setAudioTestMicDevices(devices.filter(d => d.kind === 'audioinput'));
    }).catch(() => {});
  }, [showAudioTest]);

  // Voice Mode selector is driven by the DugBee strip mic/conversation controls.

  const setActiveAgent = useCallback(async (agentId: string | null) => {
    await invoke('vc_set_active_agent', { agentId }).catch(() => {});
    await refreshState();
  }, [refreshState]);

  const handleStop = useCallback(async () => {
    await invoke('vc_stop_all').catch(() => {});
    onStop();
    await refreshState();
  }, [onStop, refreshState]);

  const activatePanel = useCallback(async () => {
    await invoke('vc_set_panel_agents', { agentA: panelAgentA, agentB: panelAgentB }).catch(() => {});
    setShowPanelSetup(false);
    await refreshState();
  }, [panelAgentA, panelAgentB, refreshState]);

  const clearPanel = useCallback(async () => {
    await invoke('vc_clear_panel').catch(() => {});
    await refreshState();
  }, [refreshState]);

  const popBriefing = useCallback(async () => {
    const b = await invoke<BriefingEvent | null>('vc_pop_briefing').catch(() => null);
    if (b) {
      onSendText(`DugBee, read this briefing: ${b.summary}`);
    }
    await refreshState();
  }, [onSendText, refreshState]);

  const dismissBriefing = useCallback(async (id: string) => {
    await invoke('vc_dismiss_briefing', { id }).catch(() => {});
    await refreshState();
  }, [refreshState]);

  const s = state;

  return (
    <div data-voice-control-center="true" style={{
      position: 'fixed',
      bottom: 130,       // sits above the BeeStrip (~100px) with 30px breathing room
      right: 16,
      zIndex: VOICE_CONTROL_TOP_Z_INDEX,
      width: 340,
      maxHeight: '80vh', // never taller than 80% of the viewport
      background: '#161b22',
      border: '1px solid #30363d',
      borderRadius: 12,
      overflow: 'hidden', // clips children to rounded corners
      fontFamily: 'system-ui, sans-serif',
      color: '#e6edf3',
      boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
      userSelect: 'none',
    }}>

      {/* Header */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '12px 16px', background: '#0d1117',
        borderBottom: '1px solid #30363d',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 18 }}>🎙️</span>
          <span style={{ fontWeight: 700, fontSize: 14 }}>Voice Control Center</span>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {/* Live indicators */}
          {isSpeaking && (
            <span style={{
              fontSize: 10, padding: '2px 6px', borderRadius: 4,
              background: '#7c3aed', color: '#fff', fontWeight: 600,
            }}>🔊 SPEAKING</span>
          )}
          {isListening && (
            <span style={{
              fontSize: 10, padding: '2px 6px', borderRadius: 4,
              background: '#059669', color: '#fff', fontWeight: 600,
            }}>🎤 LISTENING</span>
          )}
          <button onClick={onClose} style={{
            background: 'none', border: 'none', color: '#8b949e',
            cursor: 'pointer', fontSize: 16, padding: 2,
          }}>✕</button>
        </div>
      </div>

      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16,
        overflowY: 'auto', maxHeight: 'calc(80vh - 54px)' }}>

        <section style={{
          padding: 12,
          borderRadius: 10,
          border: '1px solid #30363d',
          background: '#0d1117',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Bee Strip Tools
            </div>
            <span style={{
              fontSize: 10,
              padding: '3px 7px',
              borderRadius: 999,
              border: `1px solid ${
                ttsStartupStatus === 'ready' ? '#22c55e66' :
                ttsStartupStatus === 'fallback' ? '#ef444466' :
                '#f59e0b66'
              }`,
              background: '#161b22',
              color:
                ttsStartupStatus === 'ready' ? '#86efac' :
                ttsStartupStatus === 'fallback' ? '#fca5a5' :
                '#fbbf24',
              fontWeight: 700,
              whiteSpace: 'nowrap',
            }}
            title={`Current TTS engine: ${ttsEngineLabel}`}
            >
              Voice: {ttsStartupStatus} - {ttsEngineLabel}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              onClick={toggleConversationHistory}
              style={{
                padding: '7px 8px',
                borderRadius: 7,
                border: '1px solid #30363d',
                background: showConversationHistory ? '#312e81' : '#161b22',
                color: '#e6edf3',
                cursor: 'pointer',
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              Conversation History
            </button>
            <button
              data-bee-diag-trigger="true"
              onClick={(e) => onOpenDiagnostics?.(e.currentTarget.getBoundingClientRect())}
              style={{
                padding: '7px 8px',
                borderRadius: 7,
                border: diagnosticsOpen ? '1px solid #60a5fa' : '1px solid #30363d',
                background: diagnosticsOpen ? 'rgba(37,99,235,0.25)' : '#161b22',
                color: '#e6edf3',
                cursor: onOpenDiagnostics ? 'pointer' : 'not-allowed',
                fontSize: 11,
                fontWeight: 700,
                opacity: onOpenDiagnostics ? 1 : 0.55,
              }}
              disabled={!onOpenDiagnostics}
            >
              Voice Diagnostics
            </button>
          </div>

          <div>
            <div style={{ fontSize: 10, color: '#8b949e', marginBottom: 5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Speaking Style
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}>
              {COE_SPEECH_MODES.map(mode => (
                <button
                  key={mode}
                  onClick={() => onSpeechModeChange?.(mode)}
                  disabled={!onSpeechModeChange}
                  style={{
                    padding: '6px 4px',
                    borderRadius: 6,
                    border: speechMode === mode ? '1px solid rgba(245,158,11,0.75)' : '1px solid #30363d',
                    background: speechMode === mode ? 'rgba(245,158,11,0.20)' : '#161b22',
                    color: speechMode === mode ? '#fbbf24' : '#8b949e',
                    cursor: onSpeechModeChange ? 'pointer' : 'not-allowed',
                    fontSize: 10,
                    fontWeight: speechMode === mode ? 800 : 600,
                  }}
                  title={`${COE_SPEECH_MODE_LABELS[mode]} speaking style`}
                >
                  {mode === 'dictation' ? 'Dict' : COE_SPEECH_MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 10, color: '#8b949e', marginBottom: 5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Conversation Pause
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}>
              {([800, 1500, 3000] as const).map(ms => (
                <button
                  key={ms}
                  onClick={() => onSilenceThresholdChange?.(ms)}
                  disabled={!onSilenceThresholdChange}
                  style={{
                    padding: '6px 4px',
                    borderRadius: 6,
                    border: silenceThresholdMs === ms ? '1px solid rgba(129,140,248,0.75)' : '1px solid #30363d',
                    background: silenceThresholdMs === ms ? 'rgba(99,102,241,0.24)' : '#161b22',
                    color: silenceThresholdMs === ms ? '#a5b4fc' : '#8b949e',
                    cursor: onSilenceThresholdChange ? 'pointer' : 'not-allowed',
                    fontSize: 10,
                    fontWeight: silenceThresholdMs === ms ? 800 : 600,
                  }}
                  title={`Silence timeout: ${ms === 800 ? '0.8s fast' : ms === 1500 ? '1.5s default' : '3s patient'}`}
                >
                  {ms === 800 ? '0.8s' : ms === 1500 ? '1.5s' : '3s'}
                </button>
              ))}
            </div>
          </div>

          {showConversationHistory && (
            <div style={{
              maxHeight: 210,
              overflowY: 'auto',
              borderRadius: 8,
              border: '1px solid #21262d',
              background: '#090d14',
              padding: 8,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 10, color: '#8b949e', fontWeight: 700 }}>This Session</span>
                <button
                  onClick={loadConversationHistory}
                  disabled={conversationHistoryLoading}
                  style={{
                    border: '1px solid #30363d',
                    background: '#161b22',
                    color: '#8b949e',
                    borderRadius: 5,
                    padding: '2px 6px',
                    fontSize: 10,
                    cursor: conversationHistoryLoading ? 'default' : 'pointer',
                  }}
                >
                  {conversationHistoryLoading ? '...' : 'Refresh'}
                </button>
              </div>
              {conversationHistoryLoading ? (
                <div style={{ fontSize: 11, color: '#6e7681', padding: '10px 0' }}>Loading conversation history...</div>
              ) : conversationHistory.length === 0 ? (
                <div style={{ fontSize: 11, color: '#6e7681', padding: '10px 0' }}>No conversation yet this session.</div>
              ) : (
                [...conversationHistory].reverse().map(row => (
                  <div key={row.id} style={{
                    padding: '6px 0',
                    borderBottom: '1px solid rgba(255,255,255,0.05)',
                  }}>
                    <div style={{
                      fontSize: 9,
                      color: row.turn === 'user' ? '#a5b4fc' : '#fbbf24',
                      fontWeight: 800,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      marginBottom: 2,
                    }}>
                      {row.turn === 'user' ? 'You' : 'DugBee'}
                    </div>
                    <div style={{ fontSize: 11, color: '#c9d1d9', lineHeight: 1.45 }}>
                      {row.turn === 'user' ? row.input_text : row.response_text}
                    </div>
                    {row.intent && (
                      <div style={{ fontSize: 9, color: '#6e7681', marginTop: 2 }}>{row.intent}</div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </section>

        {/* STOP button — always visible, always works */}
        <button onClick={handleStop} style={{
          width: '100%', padding: '10px 0', borderRadius: 8,
          background: '#dc2626', border: 'none', color: '#fff',
          fontSize: 15, fontWeight: 700, cursor: 'pointer',
          letterSpacing: '0.05em',
          transition: 'background 0.15s',
        }}
          onMouseEnter={e => (e.currentTarget.style.background = '#b91c1c')}
          onMouseLeave={e => (e.currentTarget.style.background = '#dc2626')}
        >
          ⏹ STOP (Stop Speaking / Stop Listening)
        </button>

        {/* ── 🎧 Audio Test Panel ─────────────────────────────────────── */}
        <section>
          <button onClick={() => { setShowAudioTest(v => !v); if (showAudioTest) stopMicTest(); }}
            style={{ width: '100%', background: 'none', border: '1px solid #30363d', borderRadius: 8,
              color: '#e6edf3', fontSize: 13, fontWeight: 600, padding: '8px 12px',
              cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>🎧 Audio Test</span>
            <span style={{ fontSize: 11, color: '#8b949e' }}>{showAudioTest ? '▲' : '▼'}</span>
          </button>
          {showAudioTest && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10,
              background: '#0d1117', borderRadius: 8, padding: 12, border: '1px solid #21262d' }}>

              {/* Device info */}
              {audioTestMicDevice && (
                <div style={{ fontSize: 11, color: '#8b949e', lineHeight: 1.6 }}>
                  🎤 <b style={{ color: '#e6edf3' }}>Mic:</b> {audioTestMicDevice}<br/>
                  🔊 <b style={{ color: '#e6edf3' }}>Output:</b> {audioTestOutputDevice || 'Default'}
                </div>
              )}

              {/* Mic test */}
              <div>
                <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 6, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Microphone Test</div>

                {/* Device selector — populated when panel opens */}
                {audioTestMicDevices.length > 1 && (
                  <select
                    value={audioTestSelectedDeviceId}
                    onChange={e => setAudioTestSelectedDeviceId(e.target.value)}
                    disabled={audioTestMicStatus === 'testing'}
                    style={{
                      width: '100%', marginBottom: 6, padding: '5px 8px',
                      background: '#161b22', color: '#e6edf3',
                      border: '1px solid #30363d', borderRadius: 6,
                      fontSize: 11, cursor: 'pointer',
                    }}
                  >
                    <option value="">Default mic (system default)</option>
                    {audioTestMicDevices.map(d => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || `Mic ${d.deviceId.slice(0, 8)}`}
                      </option>
                    ))}
                  </select>
                )}

                <button onClick={audioTestMicStatus === 'testing' ? () => stopMicTest(true) : runMicTest}
                  style={{ width: '100%', padding: '8px 0', borderRadius: 6, border: 'none',
                    background: audioTestMicStatus === 'testing' ? '#dc2626' : '#1f6feb',
                    color: '#fff', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>
                  {audioTestMicStatus === 'testing' ? '⏹ Stop Test' :
                   audioTestMicStatus === 'granted' ? '🔄 Run Test Again' :
                   audioTestMicStatus === 'denied' ? '⚠️ Permission Denied — Retry' :
                   audioTestMicStatus === 'unavailable' ? '🚫 Not Available — Retry' :
                   '🎤 Test Microphone (30s)'}
                </button>

                {/* ── Live spectrum + level meter (only while actively testing) ── */}
                {audioTestMicStatus === 'testing' && (
                  <div style={{ marginTop: 10 }}>
                    {/* Spectrum analyzer canvas */}
                    <canvas
                      ref={audioTestCanvasRef}
                      width={280}
                      height={72}
                      style={{
                        width: '100%', height: 72, display: 'block',
                        borderRadius: 6, background: '#0d1117',
                        border: '1px solid #21262d',
                      }}
                    />
                    {/* VU bar */}
                    <div style={{
                      marginTop: 6, height: 18, background: '#21262d',
                      borderRadius: 9, overflow: 'hidden', position: 'relative',
                    }}>
                      <div style={{
                        height: '100%', borderRadius: 9,
                        width: `${audioTestMicLevel}%`,
                        background: audioTestMicLevel < 3 ? '#374151'
                          : audioTestMicLevel < 25 ? '#f59e0b'
                          : audioTestMicLevel < 75 ? '#22c55e'
                          : '#ef4444',
                        transition: 'width 0.05s linear, background 0.15s',
                      }} />
                      <div style={{
                        position: 'absolute', inset: 0,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        fontSize: 9, fontWeight: 800, color: 'rgba(255,255,255,0.65)',
                        pointerEvents: 'none', letterSpacing: '0.05em',
                      }}>
                        {audioTestMicLevel < 1 ? 'SILENT — speak or tap the mic' : `${Math.round(audioTestMicLevel)}%`}
                      </div>
                    </div>
                    {/* Status line */}
                    <div style={{ fontSize: 10, color: '#8b949e', marginTop: 5, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>
                        {audioTestMicLevel < 2
                          ? '🔴 No audio — speak now'
                          : audioTestMicLevel < 20
                          ? '🟡 Low — speak louder or raise Windows mic volume'
                          : '🟢 Audio detected!'}
                      </span>
                      <span style={{ fontWeight: 600 }}>peak {Math.round(audioTestPeakLevel)}%</span>
                    </div>
                  </div>
                )}

                {/* ── Result card (shown after test ends) ── */}
                {audioTestMicStatus === 'granted' && (
                  <div style={{
                    marginTop: 8, padding: '10px 12px', borderRadius: 6,
                    border: `1px solid ${audioTestPeakLevel >= 10 ? '#22c55e55' : '#f59e0b55'}`,
                    background: audioTestPeakLevel >= 10 ? '#091d12' : '#1a1500',
                  }}>
                    {audioTestPeakLevel >= 10 ? (
                      <>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#22c55e', marginBottom: 4 }}>
                          ✅ Microphone is working
                        </div>
                        <div style={{ fontSize: 11, color: '#8b949e' }}>
                          Peak: <b style={{ color: '#e6edf3' }}>{Math.round(audioTestPeakLevel)}%</b>
                          {audioTestMicDevice ? ` · ${audioTestMicDevice}` : ''}
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#f59e0b', marginBottom: 4 }}>
                          ⚠️ No audio detected (peak {Math.round(audioTestPeakLevel)}%)
                        </div>
                        <div style={{ fontSize: 11, color: '#8b949e', lineHeight: 1.7 }}>
                          Try these steps:<br/>
                          ① Right-click the speaker tray icon → <b style={{ color: '#c9d1d9' }}>Sound settings</b> → raise mic volume<br/>
                          ② Select a different device in the dropdown above<br/>
                          ③ Bluetooth headset: make sure it's in <b style={{ color: '#c9d1d9' }}>HFP mode</b> (mic only active when not playing audio — wait 1s after DugBee finishes speaking)
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* ── Permission denied ── */}
                {audioTestMicStatus === 'denied' && (
                  <div style={{ fontSize: 11, color: '#f59e0b', marginTop: 6, lineHeight: 1.5 }}>
                    ⚠️ Microphone access denied by WebView2.<br/>
                    Enable <b>Desktop apps mic access</b> in Windows Privacy settings, then click Retry above.
                    <button
                      onClick={() => invoke('open_win_settings', { uri: 'ms-settings:privacy-microphone' }).catch(() => {})}
                      style={{
                        display: 'block', marginTop: 8, width: '100%',
                        padding: '6px 0', borderRadius: 6, border: 'none',
                        background: '#374151', color: '#f59e0b',
                        cursor: 'pointer', fontSize: 12, fontWeight: 600,
                      }}
                    >
                      🔗 Open Windows Mic Privacy Settings
                    </button>
                  </div>
                )}

                {/* ── Not found / in use ── */}
                {audioTestMicStatus === 'unavailable' && (
                  <div style={{ fontSize: 11, color: '#ef4444', marginTop: 6, lineHeight: 1.5 }}>
                    🚫 Microphone not found or in use by another app.<br/>
                    Try selecting a different device above, or close other recording apps.
                  </div>
                )}
              </div>

              {/* Speaker test */}
              <div>
                <div style={{ fontSize: 11, color: '#8b949e', marginBottom: 6, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Speaker / Headphone Test</div>
                <button onClick={runSpeakerTest} disabled={audioTestSpeakerStatus === 'testing'}
                  style={{ width: '100%', padding: '7px 0', borderRadius: 6, border: 'none',
                    background: audioTestSpeakerStatus === 'testing' ? '#374151' :
                                audioTestSpeakerStatus === 'ok' ? '#059669' :
                                audioTestSpeakerStatus === 'error' ? '#dc2626' : '#1f6feb',
                    color: '#fff', fontWeight: 600, fontSize: 13,
                    cursor: audioTestSpeakerStatus === 'testing' ? 'not-allowed' : 'pointer' }}>
                  {audioTestSpeakerStatus === 'testing' ? '🔊 Playing…' :
                   audioTestSpeakerStatus === 'ok' ? '✅ Heard it — Test Again' :
                   audioTestSpeakerStatus === 'error' ? '❌ Failed — Retry' :
                   '🔊 Test Speaker / Headphones'}
                </button>
                {audioTestSpeakerStatus === 'error' && (
                  <div style={{ fontSize: 11, color: '#f59e0b', marginTop: 6, lineHeight: 1.5 }}>
                    DugBee TTS server may be down. Try restarting the app.
                  </div>
                )}
              </div>

              {/* Bluetooth note */}
              <div style={{ fontSize: 11, color: '#6b7280', lineHeight: 1.6, borderTop: '1px solid #21262d', paddingTop: 8 }}>
                <b style={{ color: '#8b949e' }}>🔵 Bluetooth AirPods note:</b><br/>
                Windows switches between A2DP (high-quality audio out) and HFP (mic-enabled, lower quality) profiles. While DugBee is speaking, the mic may be inactive. Wait ~1s after audio stops before speaking for best results.
              </div>

            </div>
          )}
        </section>

        {/* ── 🎤 Voice Input — Push-to-Talk ─────────────────────────── */}
        <section style={{ padding: '10px 14px', borderRadius: 8, border: `1px solid ${isListening ? '#22c55e55' : '#21262d'}`, background: '#0d1117', transition: 'border-color 0.2s' }}>
          <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 600, marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            🎤 Voice Input (browser ASR)
          </div>
          <div style={{ fontSize: 11, color: '#6e7681', lineHeight: 1.5, marginBottom: 8 }}>
            {beeVoiceContract.asr.shortHint}
          </div>
          <div style={{ fontSize: 11, color: '#8b949e', lineHeight: 1.5, marginBottom: 8, padding: '6px 8px', borderRadius: 6, background: '#161b22', border: '1px solid #21262d' }}>
            <b style={{ color: '#c9d1d9' }}>{beeVoiceContract.wakeWord.statusLabel}:</b> {beeVoiceContract.wakeWord.shortHint}
          </div>

          {/* PTT big button */}
          <button
            onClick={onStartListening}
            disabled={!onStartListening}
            style={{
              width: '100%', padding: '10px 0', borderRadius: 8, border: 'none',
              background: isListening
                ? 'linear-gradient(135deg,#15803d,#16a34a)'
                : '#1f6feb',
              color: '#fff', fontWeight: 700, fontSize: 14,
              cursor: onStartListening ? 'pointer' : 'not-allowed',
              boxShadow: isListening ? '0 0 16px rgba(34,197,94,0.45)' : 'none',
              transition: 'background 0.2s, box-shadow 0.2s',
            }}
          >
            {isListening ? '🎙️ Listening… click to cancel' : '🎤 Push to Talk'}
          </button>
          {!onStartListening && (
            <div style={{ fontSize: 11, color: '#f59e0b', marginTop: 6, lineHeight: 1.5 }}>
              {beeVoiceContract.asr.unavailableMessage}
            </div>
          )}

          {/* Status / hint */}
          {isListening ? (
            <div style={{ fontSize: 11, color: '#4ade80', marginTop: 6, textAlign: 'center', fontWeight: 600 }}>
              Speak now — DugBee is listening
            </div>
          ) : (
            <div style={{ fontSize: 11, color: '#6e7681', marginTop: 6, lineHeight: 1.5 }}>
              Click 🎤 to start browser speech recognition. If the API is unavailable, type to DugBee instead.
              {isConversationMode && (
                <div style={{ marginTop: 5, padding: '4px 8px', borderRadius: 5, background: 'rgba(251,191,36,0.12)', border: '1px solid rgba(251,191,36,0.3)', color: '#f59e0b', fontWeight: 600 }}>
                  💬 {beeVoiceContract.conversation.shortHint}
                </div>
              )}
              {!isConversationMode && (
                <div style={{ marginTop: 4, color: '#484f58' }}>
                  Toggle 💬 in the DugBee bar for continuous conversation.
                </div>
              )}
            </div>
          )}
        </section>

        {/* Participants */}
        <section>
          <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 600, marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            Participants — click to route
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(s?.participants ?? []).map(p => {
              const color = PARTICIPANT_COLORS[p.role] ?? '#6b7280';
              const isActive = p.active && s?.mode !== 'push_to_talk';
              return (
                <button
                  key={p.id}
                  onClick={() => {
                    if (p.id === 'dugbee') {
                      setActiveAgent(null);
                    } else {
                      setActiveAgent(p.id);
                    }
                  }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10,
                    padding: '8px 10px', borderRadius: 7,
                    border: isActive ? `1.5px solid ${color}` : '1px solid #21262d',
                    background: isActive ? `${color}18` : '#0d1117',
                    cursor: 'pointer', textAlign: 'left',
                    transition: 'all 0.15s',
                  }}
                >
                  {/* Status dot */}
                  <div style={{
                    width: 8, height: 8, borderRadius: '50%',
                    background: isActive ? color : '#30363d',
                    boxShadow: isActive ? `0 0 6px ${color}` : 'none',
                    flexShrink: 0,
                  }} />
                  <div style={{ flex: 1 }}>
                    <div style={{
                      fontSize: 13, fontWeight: isActive ? 700 : 400,
                      color: isActive ? color : '#c9d1d9',
                    }}>
                      {p.label}
                      {p.id === 'dugbee' && ' (always moderating)'}
                    </div>
                    {isActive && s?.mode === 'agent' && (
                      <div style={{ fontSize: 10, color: '#6e7681', marginTop: 1 }}>
                        Active — speaking through DugBee's voice
                      </div>
                    )}
                  </div>
                  {isActive && (
                    <span style={{ fontSize: 10, color: '#6e7681' }}>active</span>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {/* Panel Mode Setup */}
        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Panel Mode
            </div>
            {s?.mode === 'panel' ? (
              <button onClick={clearPanel} style={{
                fontSize: 11, padding: '2px 8px', borderRadius: 4,
                background: '#dc2626', border: 'none', color: '#fff', cursor: 'pointer',
              }}>End Panel</button>
            ) : (
              <button onClick={() => setShowPanelSetup(v => !v)} style={{
                fontSize: 11, padding: '2px 8px', borderRadius: 4,
                background: '#1f6feb', border: 'none', color: '#fff', cursor: 'pointer',
              }}>
                {showPanelSetup ? 'Cancel' : 'Setup Panel'}
              </button>
            )}
          </div>

          {s?.mode === 'panel' && (
            <div style={{
              padding: '8px 10px', borderRadius: 7,
              border: '1.5px solid #8b5cf6', background: '#1a0a2e',
              fontSize: 12, color: '#c4b5fd',
            }}>
              <span style={{ fontWeight: 700 }}>Panel active:</span>{' '}
              {s.panel_agents.map((a, i) => (
                <span key={a}>
                  {a === 'claude' ? 'Claude' : a === 'chatgpt' ? 'ChatGPT' : a}
                  {i < s.panel_agents.length - 1 ? ' + ' : ''}
                </span>
              ))}
              <div style={{ marginTop: 4, color: '#9ca3af', fontSize: 11 }}>
                Ask your question — DugBee will route to each agent in turn.
              </div>
            </div>
          )}

          {showPanelSetup && s?.mode !== 'panel' && (
            <div style={{
              padding: 12, borderRadius: 8, border: '1px solid #30363d',
              background: '#0d1117', display: 'flex', flexDirection: 'column', gap: 8,
            }}>
              <div style={{ fontSize: 12, color: '#8b949e' }}>
                Select two agents for the moderated room:
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <select
                  value={panelAgentA}
                  onChange={e => setPanelAgentA(e.target.value)}
                  style={{
                    flex: 1, padding: '6px 8px', borderRadius: 6,
                    background: '#161b22', border: '1px solid #30363d',
                    color: '#e6edf3', fontSize: 13,
                  }}
                >
                  <option value="claude">Claude</option>
                  <option value="chatgpt">ChatGPT</option>
                  <option value="ollama:llama3">Local (llama3)</option>
                </select>
                <span style={{ alignSelf: 'center', color: '#6e7681', fontSize: 12 }}>+</span>
                <select
                  value={panelAgentB}
                  onChange={e => setPanelAgentB(e.target.value)}
                  style={{
                    flex: 1, padding: '6px 8px', borderRadius: 6,
                    background: '#161b22', border: '1px solid #30363d',
                    color: '#e6edf3', fontSize: 13,
                  }}
                >
                  <option value="chatgpt">ChatGPT</option>
                  <option value="claude">Claude</option>
                  <option value="ollama:llama3">Local (llama3)</option>
                </select>
              </div>
              <button onClick={activatePanel} style={{
                padding: '7px 0', borderRadius: 6,
                background: '#8b5cf6', border: 'none', color: '#fff',
                fontSize: 13, fontWeight: 600, cursor: 'pointer',
              }}>
                🎙️ Start Panel
              </button>
              <div style={{ fontSize: 11, color: '#6e7681' }}>
                Turn order: You → {panelAgentA === 'claude' ? 'Claude' : panelAgentA === 'chatgpt' ? 'ChatGPT' : 'Local'} → {panelAgentB === 'claude' ? 'Claude' : panelAgentB === 'chatgpt' ? 'ChatGPT' : 'Local'} → You
              </div>
            </div>
          )}
        </section>

        {/* Briefing Queue */}
        {(s?.queue_depth ?? 0) > 0 && (
          <section>
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8,
            }}>
              <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                Agent Briefings
              </div>
              <span style={{
                fontSize: 11, padding: '2px 7px', borderRadius: 10,
                background: s!.next_briefing?.priority === 'high' ? '#dc2626' : '#1f6feb',
                color: '#fff', fontWeight: 700,
              }}>
                {s!.queue_depth} waiting
              </span>
            </div>

            {s?.next_briefing && (
              <div style={{
                padding: '10px 12px', borderRadius: 8,
                border: `1.5px solid ${s.next_briefing.priority === 'high' ? '#dc2626' : '#30363d'}`,
                background: s.next_briefing.priority === 'high' ? '#1a0505' : '#0d1117',
                display: 'flex', flexDirection: 'column', gap: 6,
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#f59e0b' }}>
                    {s.next_briefing.role}
                  </span>
                  {s.next_briefing.action_needed && (
                    <span style={{ fontSize: 10, color: '#dc2626', fontWeight: 700 }}>⚠ ACTION NEEDED</span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: '#c9d1d9', lineHeight: 1.5 }}>
                  {s.next_briefing.summary}
                </div>
                {/* Suggested reply chips */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
                  {s.next_briefing.suggested_replies.map(reply => (
                    <button
                      key={reply}
                      onClick={() => onSendText(reply)}
                      style={{
                        padding: '3px 10px', borderRadius: 12,
                        background: '#1f2937', border: '1px solid #374151',
                        color: '#9ca3af', cursor: 'pointer', fontSize: 11,
                        transition: 'all 0.15s',
                      }}
                      onMouseEnter={e => {
                        e.currentTarget.style.background = '#374151';
                        e.currentTarget.style.color = '#e6edf3';
                      }}
                      onMouseLeave={e => {
                        e.currentTarget.style.background = '#1f2937';
                        e.currentTarget.style.color = '#9ca3af';
                      }}
                    >
                      {reply}
                    </button>
                  ))}
                  <button
                    onClick={() => popBriefing()}
                    style={{
                      padding: '3px 10px', borderRadius: 12,
                      background: '#f59e0b22', border: '1px solid #f59e0b',
                      color: '#f59e0b', cursor: 'pointer', fontSize: 11, fontWeight: 600,
                    }}
                  >
                    🔊 Read aloud
                  </button>
                  <button
                    onClick={() => dismissBriefing(s.next_briefing!.id)}
                    style={{
                      padding: '3px 10px', borderRadius: 12,
                      background: '#1f2937', border: '1px solid #374151',
                      color: '#6e7681', cursor: 'pointer', fontSize: 11,
                    }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* D3: Briefing History — persistent log from DB */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
        }}>
          <div
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              cursor: 'pointer', userSelect: 'none',
            }}
            onClick={() => {
              setShowBriefingHistory(v => !v);
              if (!showBriefingHistory) loadBriefingHistory();
            }}
          >
            <span style={{ fontWeight: 600, color: '#8b949e', fontSize: 11 }}>
              📋 Briefing History
              {briefingUnread > 0 && (
                <span style={{
                  marginLeft: 6, padding: '1px 6px', borderRadius: 10,
                  background: '#dc2626', color: '#fff', fontSize: 9, fontWeight: 700,
                }}>
                  {briefingUnread}
                </span>
              )}
            </span>
            <span style={{ fontSize: 10, color: '#444' }}>{showBriefingHistory ? '▲' : '▼'}</span>
          </div>

          {showBriefingHistory && (
            <div style={{ marginTop: 8 }}>
              {briefingHistory.length === 0 ? (
                <div style={{ fontSize: 10, color: '#444' }}>No briefings yet</div>
              ) : (
                <>
                  {briefingHistory.map(entry => (
                    <div
                      key={entry.id}
                      style={{
                        padding: '6px 8px', borderRadius: 6, marginBottom: 4,
                        border: `1px solid ${entry.read_at ? '#161b22' : '#30363d'}`,
                        background: entry.read_at ? '#080c10' : '#0d1117',
                        opacity: entry.read_at ? 0.65 : 1,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                        <span style={{
                          fontSize: 8, fontWeight: 700, padding: '1px 4px', borderRadius: 3,
                          background: entry.priority === 'high' ? '#450a0a' : '#1e293b',
                          color: entry.priority === 'high' ? '#f87171' : '#60a5fa',
                        }}>
                          {entry.priority.toUpperCase()}
                        </span>
                        <span style={{ fontSize: 10, color: '#f59e0b', fontWeight: 600 }}>{entry.role}</span>
                        {entry.action_needed && (
                          <span style={{ fontSize: 9, color: '#dc2626', fontWeight: 700 }}>⚠ ACTION</span>
                        )}
                        {!entry.read_at && (
                          <button
                            onClick={() => acknowledgeBriefing(entry.id)}
                            style={{
                              marginLeft: 'auto', padding: '1px 6px', borderRadius: 3,
                              border: '1px solid #21262d', background: '#161b22',
                              color: '#8b949e', cursor: 'pointer', fontSize: 9,
                            }}
                          >
                            Mark read
                          </button>
                        )}
                      </div>
                      <div style={{ fontSize: 10, color: '#c9d1d9', lineHeight: 1.4 }}>
                        {entry.summary}
                      </div>
                      {entry.suggested_replies.length > 0 && (
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                          {entry.suggested_replies.map(r => (
                            <button
                              key={r}
                              onClick={() => { onSendText(r); acknowledgeBriefing(entry.id); }}
                              style={{
                                padding: '2px 7px', borderRadius: 10, fontSize: 9,
                                background: '#1f2937', border: '1px solid #374151',
                                color: '#9ca3af', cursor: 'pointer',
                              }}
                            >
                              {r}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  <button
                    onClick={clearReadBriefings}
                    style={{
                      marginTop: 4, padding: '3px 0', width: '100%', borderRadius: 4,
                      border: '1px solid #21262d', background: '#080c10',
                      color: '#6e7681', cursor: 'pointer', fontSize: 10,
                    }}
                  >
                    Clear read (older than 7 days)
                  </button>
                </>
              )}
            </div>
          )}
        </section>

        {/* Handoff Proposal Card — shown when BitNet wants to escalate */}
        {brainState?.handoff_state === 'handoff_pending' && brainState.handoff_proposal && (
          <section style={{
            padding: '12px 14px', borderRadius: 10,
            border: '2px solid #f59e0b',
            background: 'linear-gradient(135deg, #1c1a0f 0%, #0d1117 100%)',
            animation: 'bee-pulse-amber 2s infinite',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <span style={{ fontSize: 20 }}>📡</span>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#f59e0b' }}>
                  Escalation Requested
                </div>
                <div style={{ fontSize: 11, color: '#9ca3af' }}>
                  Choose one API provider for a single elevated answer
                </div>
              </div>
              <div style={{
                marginLeft: 'auto', fontSize: 12, fontWeight: 700,
                color: '#f6ad55', minWidth: 24, textAlign: 'right',
              }}>
                {handoffCountdown}s
              </div>
            </div>
            <div style={{
              fontSize: 12, color: '#e2e8f0', lineHeight: 1.6,
              background: 'rgba(0,0,0,0.25)', padding: '8px 10px', borderRadius: 6,
              marginBottom: 10,
            }}>
              {brainState.handoff_proposal.session_summary}
            </div>
            <div style={{
              fontSize: 11, color: '#9ca3af', marginBottom: 8,
            }}>
              One-shot handoff. DugBee uses the lowest-cost capable model for the provider, then returns local.
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {[
                ['openai', 'ChatGPT (OpenAI)'],
                ['anthropic', 'Claude (Anthropic)'],
                ['deepseek', 'DeepSeek'],
                ['google', 'Gemini (Google)'],
                ['mistral', 'Mistral Large'],
                ['openrouter', 'OpenRouter'],
              ].map(([provider, label]) => (
                <button
                  key={provider}
                  onClick={() => {
                    onSendText(`Yes, use ${label}`);
                    setTimeout(() => { void refreshBrainState(); }, 1200);
                  }}
                  style={{
                    flex: '1 1 30%', padding: '8px 0', borderRadius: 6,
                    background: '#166534', border: '1px solid #16a34a',
                    color: '#86efac', cursor: 'pointer', fontSize: 12, fontWeight: 700,
                    minWidth: 116,
                  }}
                >
                  Yes, use {label}
                </button>
              ))}
              <button
                onClick={() => {
                  onSendText('Stay local');
                  setTimeout(() => { void refreshBrainState(); }, 1200);
                }}
                style={{
                  flex: '1 1 100%', padding: '8px 0', borderRadius: 6,
                  background: '#374151', border: '1px solid #4b5563',
                  color: '#9ca3af', cursor: 'pointer', fontSize: 13,
                }}
              >
                Stay local
              </button>
            </div>
          </section>
        )}

        {/* Premium Session Banner — shown when Claude/ChatGPT is active */}
        {brainState?.handoff_state === 'premium_active' && (
          <section style={{
            padding: '10px 14px', borderRadius: 8,
            border: '1.5px solid #8b5cf6',
            background: '#1a0a2e',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#c4b5fd' }}>
                🟣 Premium brain active · ⚡ BitNet paused
              </div>
              <div style={{ fontSize: 11, color: '#6e7681', marginTop: 2 }}>
                Session:{' '}
                <span style={{ color: '#a5b4fc' }}>
                  {Math.floor((brainState.premium_session_elapsed_secs ?? 0) / 60)}m {(brainState.premium_session_elapsed_secs ?? 0) % 60}s
                </span>
                {' '}· Cost:{' '}
                <span style={{ color: '#86efac', fontWeight: 600 }}>
                  ${(brainState.premium_cost_estimate ?? 0).toFixed(4)}
                </span>
              </div>
            </div>
            <button
              onClick={async () => {
                const msg = await invoke<string>('dugbee_brain_end_premium_session').catch(() => '');
                if (msg) onSendText(msg);
                await refreshBrainState();
              }}
              style={{
                padding: '6px 12px', borderRadius: 6,
                background: '#1f1035', border: '1px solid #6d28d9',
                color: '#c4b5fd', cursor: 'pointer', fontSize: 12, fontWeight: 600,
              }}
            >
              End Session
            </button>
          </section>
        )}

        {/* DugBee Brain Selector — capability-based discovery */}
        <section>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <div style={{ fontSize: 11, color: '#8b949e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              🧠 DugBee Brain
            </div>
            <button
              onClick={discoverBrains}
              disabled={discovering}
              style={{
                padding: '2px 8px', borderRadius: 4, border: '1px solid #30363d',
                background: '#0d1117', color: discovering ? '#444' : '#8b949e',
                cursor: discovering ? 'default' : 'pointer', fontSize: 10,
              }}
            >
              {discovering ? '⟳ scanning…' : '⟳ refresh'}
            </button>
          </div>

          {/* Off button always present */}
          <button
            onClick={() => setBrain('none')}
            style={{
              width: '100%', padding: '6px 10px', borderRadius: 6, marginBottom: 5,
              border: selectedBrain === 'none' ? '1.5px solid #f59e0b' : '1px solid #30363d',
              background: selectedBrain === 'none' ? '#1c1a0f' : '#0d1117',
              color: selectedBrain === 'none' ? '#f59e0b' : '#8b949e',
              cursor: 'pointer', fontSize: 11, textAlign: 'left',
              display: 'flex', alignItems: 'center', gap: 8,
            }}
          >
            <span>⬜</span>
            <span style={{ fontWeight: selectedBrain === 'none' ? 700 : 400 }}>Off — templates only</span>
            <span style={{ marginLeft: 'auto', fontSize: 9, opacity: 0.6 }}>free · instant</span>
          </button>

          {/* Discovered brains grouped by escalation class */}
          {discoveredBrains.length === 0 && !discovering && (
            <div style={{ fontSize: 10, color: '#444', padding: '6px 0' }}>
              Click ⟳ refresh to discover available brains
            </div>
          )}

          {(['local', 'bridge', 'api'] as const).map(cls => {
            const group = discoveredBrains.filter(b => b.escalation_class === cls);
            if (group.length === 0) return null;
            const clsLabel = cls === 'local' ? '📦 Local' : cls === 'bridge' ? '🔗 Desktop Bridge' : '☁️ API';
            return (
              <div key={cls} style={{ marginBottom: 6 }}>
                <div style={{ fontSize: 9, color: '#444', fontWeight: 600, textTransform: 'uppercase', marginBottom: 3, paddingLeft: 2 }}>
                  {clsLabel}
                </div>
                {group.map(b => (
                  <button
                    key={b.id}
                    onClick={() => b.available ? setBrain(b.id) : undefined}
                    disabled={!b.available}
                    style={{
                      width: '100%', padding: '5px 8px', borderRadius: 5, marginBottom: 3,
                      border: selectedBrain === b.id ? '1.5px solid #f59e0b'
                            : b.available ? '1px solid #21262d' : '1px solid #161b22',
                      background: selectedBrain === b.id ? '#1c1a0f'
                                : b.available ? '#0d1117' : '#080c10',
                      color: selectedBrain === b.id ? '#f59e0b'
                           : b.available ? '#c9d1d9' : '#444',
                      cursor: b.available ? 'pointer' : 'not-allowed',
                      fontSize: 11, textAlign: 'left',
                      display: 'flex', alignItems: 'center', gap: 6,
                    }}
                  >
                    <span style={{ fontSize: 13 }}>{b.icon}</span>
                    <span style={{ flex: 1, fontWeight: selectedBrain === b.id ? 700 : 400 }}>
                      {b.label}
                    </span>
                    <span style={{ fontSize: 9, opacity: 0.65 }}>
                      {b.cost_class === 'free' ? 'free' : b.cost_class === 'subscription' ? 'sub' : '$$'}
                    </span>
                    <span style={{ fontSize: 9, opacity: 0.65 }}>
                      {b.capability_score}/10
                    </span>
                    {!b.available && (
                      <span style={{ fontSize: 9, color: '#6e4f2a' }}>✗</span>
                    )}
                    {b.available && b.requires_approval && (
                      <span style={{ fontSize: 9, color: '#6d28d9' }}>⚠</span>
                    )}
                  </button>
                ))}
              </div>
            );
          })}

          {/* Selected brain status note */}
          {discoveredBrains.find(b => b.id === selectedBrain) && (
            <div style={{ fontSize: 10, color: '#6e7681', marginTop: 2, padding: '4px 6px',
              background: '#080c10', borderRadius: 4, lineHeight: 1.4 }}>
              {discoveredBrains.find(b => b.id === selectedBrain)?.status_note}
            </div>
          )}

          {/* Auto-escalate toggle */}
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '6px 10px', borderRadius: 6, background: '#0d1117',
            border: '1px solid #21262d', marginBottom: 6, marginTop: 6,
          }}>
            <span style={{ fontSize: 12, color: '#c9d1d9' }}>
              Auto-escalate when DugBee isn't sure
            </span>
            <button
              onClick={() => toggleAutoEscalate(!(brainState?.config.auto_escalate ?? false))}
              style={{
                padding: '3px 10px', borderRadius: 4, border: 'none',
                background: brainState?.config.auto_escalate ? '#166534' : '#374151',
                color: brainState?.config.auto_escalate ? '#86efac' : '#9ca3af',
                cursor: 'pointer', fontSize: 11, fontWeight: 600,
              }}
            >
              {brainState?.config.auto_escalate ? 'ON' : 'OFF'}
            </button>
          </div>

          {/* Active session indicator */}
          {brainState?.session_active && brainState.session && (
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '6px 10px', borderRadius: 6,
              background: '#0f1f0f', border: '1px solid #166534',
            }}>
              <div>
                <div style={{ fontSize: 11, color: '#86efac', fontWeight: 700 }}>
                  🧠 {brainState.session.label} · {brainState.session.turn_count} turn{brainState.session.turn_count !== 1 ? 's' : ''}
                  {' '}· {brainState.session.hard ? 'manual' : 'auto'}
                </div>
                {!brainState.session.hard && brainState.session_expires_in_secs != null && (
                  <div style={{ fontSize: 10, color: '#4ade80', marginTop: 1 }}>
                    expires in {brainState.session_expires_in_secs}s
                  </div>
                )}
              </div>
              <button
                onClick={releaseBrain}
                style={{
                  padding: '3px 8px', borderRadius: 4, border: '1px solid #166534',
                  background: 'transparent', color: '#86efac', cursor: 'pointer', fontSize: 10,
                }}
              >
                Release
              </button>
            </div>
          )}
        </section>

        {/* D2: Shell Skills panel */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
        }}>
          <div
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              cursor: 'pointer', userSelect: 'none',
            }}
            onClick={() => {
              setShowShellSkills(v => !v);
              if (!shellSkillsLoaded) loadShellSkills();
            }}
          >
            <span style={{ fontWeight: 600, color: '#8b949e', fontSize: 11 }}>🛠️ Shell Skills</span>
            <span style={{ fontSize: 10, color: '#444' }}>{showShellSkills ? '▲' : '▼'}</span>
          </div>

          {showShellSkills && (
            <div style={{ marginTop: 8 }}>
              {/* Last result banner */}
              {shellSkillLastResult && (
                <div style={{
                  padding: '4px 8px', borderRadius: 5, marginBottom: 6,
                  background: '#080c10', border: '1px solid #21262d',
                  fontSize: 10, color: '#c9d1d9', lineHeight: 1.4,
                }}>
                  {shellSkillLastResult}
                </div>
              )}

              {/* Approve pending button — shown when a tier-2 skill is waiting */}
              {shellSkillLastResult?.includes('Waiting for approval') && (
                <button
                  onClick={approveAndRunPending}
                  disabled={shellSkillRunning === 'pending'}
                  style={{
                    width: '100%', padding: '5px 0', borderRadius: 5, marginBottom: 6,
                    border: '1.5px solid #166534', background: '#0f1f0f',
                    color: '#86efac', cursor: 'pointer', fontSize: 11, fontWeight: 700,
                  }}
                >
                  {shellSkillRunning === 'pending' ? '⏳ Running…' : '✅ Approve & Run'}
                </button>
              )}

              {/* Category filter */}
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
                {['all', 'network', 'dns', 'print', 'disk', 'services', 'system'].map(cat => (
                  <button
                    key={cat}
                    onClick={() => setShellSkillCategory(cat)}
                    style={{
                      padding: '2px 7px', borderRadius: 4, fontSize: 9,
                      border: shellSkillCategory === cat ? '1px solid #f59e0b' : '1px solid #21262d',
                      background: shellSkillCategory === cat ? '#1c1a0f' : '#080c10',
                      color: shellSkillCategory === cat ? '#f59e0b' : '#6e7681',
                      cursor: 'pointer',
                    }}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {/* Skill list */}
              {shellSkills.length === 0 ? (
                <div style={{ fontSize: 10, color: '#444' }}>
                  {shellSkillsLoaded ? 'No skills found' : 'Loading…'}
                </div>
              ) : (
                shellSkills
                  .filter(s => shellSkillCategory === 'all' || s.category === shellSkillCategory)
                  .map(skill => (
                    <div
                      key={skill.id}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 6,
                        padding: '4px 6px', borderRadius: 5, marginBottom: 3,
                        border: '1px solid #161b22',
                        background: skill.enabled ? '#080c10' : '#0a0a0a',
                        opacity: skill.enabled ? 1 : 0.5,
                      }}
                    >
                      {/* Tier badge */}
                      <span style={{
                        fontSize: 8, fontWeight: 700, padding: '1px 4px',
                        borderRadius: 3,
                        background: skill.tier === 1 ? '#0f1f3d' : '#1f0f0f',
                        color: skill.tier === 1 ? '#60a5fa' : '#f87171',
                        flexShrink: 0,
                      }}>
                        T{skill.tier}
                      </span>
                      {/* Skill name + description */}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 10, color: '#c9d1d9', fontWeight: 600 }}>
                          {skill.name}
                        </div>
                        <div style={{ fontSize: 9, color: '#6e7681', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {skill.description}
                        </div>
                      </div>
                      {/* Approval badge */}
                      {skill.requires_approval && (
                        <span style={{ fontSize: 9, color: '#f59e0b', flexShrink: 0 }}>✋</span>
                      )}
                      {/* Run button */}
                      <button
                        onClick={() => quickRunSkill(skill.id, skill.requires_approval)}
                        disabled={!skill.enabled || shellSkillRunning === skill.id}
                        style={{
                          padding: '2px 7px', borderRadius: 4, fontSize: 9,
                          border: '1px solid #21262d',
                          background: shellSkillRunning === skill.id ? '#1c1a0f' : '#0d1117',
                          color: shellSkillRunning === skill.id ? '#f59e0b' : '#8b949e',
                          cursor: skill.enabled ? 'pointer' : 'not-allowed',
                          flexShrink: 0,
                        }}
                      >
                        {shellSkillRunning === skill.id ? '⏳' : '▶'}
                      </button>
                    </div>
                  ))
              )}

              {/* Voice commands reminder */}
              <div style={{ marginTop: 6, fontSize: 9, color: '#444', lineHeight: 1.6 }}>
                Say: "check my network" · "flush DNS" · "check disk space"<br />
                "list printers" · "restart spooler" · "check print queue"
              </div>
            </div>
          )}
        </section>

        {/* D5: Work Assist panel */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
        }}>
          <div
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              cursor: 'pointer', userSelect: 'none',
            }}
            onClick={() => {
              setShowWorkAssist(v => !v);
              if (!showWorkAssist) loadWorkAssistSessions();
            }}
          >
            <span style={{ fontWeight: 600, color: '#8b949e', fontSize: 11 }}>🔍 Work Assist</span>
            <span style={{ fontSize: 10, color: '#444' }}>{showWorkAssist ? '▲' : '▼'}</span>
          </div>

          {showWorkAssist && (
            <div style={{ marginTop: 8 }}>

              {/* Diagnostic category buttons */}
              <div style={{ fontSize: 10, color: '#8b949e', marginBottom: 5 }}>Run a diagnostic:</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
                {([
                  { id: 'dns',      label: '🌐 DNS',      emoji: '🌐' },
                  { id: 'printer',  label: '🖨️ Printer',  emoji: '🖨️' },
                  { id: 'disk',     label: '💾 Disk',     emoji: '💾' },
                  { id: 'network',  label: '📡 Network',  emoji: '📡' },
                  { id: 'services', label: '⚙️ Services', emoji: '⚙️' },
                ] as const).map(cat => (
                  <button
                    key={cat.id}
                    disabled={workAssistRunning !== null}
                    onClick={() => startWorkAssist(cat.id)}
                    style={{
                      padding: '3px 8px', borderRadius: 4, border: '1px solid #30363d',
                      background: workAssistRunning === cat.id ? '#1f6feb' : '#161b22',
                      color: workAssistRunning === cat.id ? '#fff' : '#c9d1d9',
                      fontSize: 10, cursor: workAssistRunning !== null ? 'not-allowed' : 'pointer',
                      opacity: workAssistRunning !== null && workAssistRunning !== cat.id ? 0.5 : 1,
                    }}
                  >
                    {workAssistRunning === cat.id ? '⏳ Running…' : cat.label}
                  </button>
                ))}
              </div>

              {/* Last session result */}
              {workAssistLastSession && (
                <div style={{
                  background: '#161b22', borderRadius: 5, padding: '6px 8px',
                  border: `1px solid ${
                    workAssistLastSession.status === 'repair_proposed' ? '#d29922'
                    : workAssistLastSession.repair_success === true ? '#238636'
                    : workAssistLastSession.repair_success === false ? '#da3633'
                    : '#21262d'
                  }`,
                  marginBottom: 8,
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontSize: 10, fontWeight: 600, color: '#8b949e' }}>
                      {workAssistLastSession.category.toUpperCase()} — {workAssistLastSession.status.replace(/_/g, ' ')}
                    </span>
                    {workAssistLastSession.status === 'repair_proposed' && (
                      <span style={{ fontSize: 9, color: '#d29922' }}>⚠️ Action recommended</span>
                    )}
                  </div>

                  <div style={{ fontSize: 10, color: '#c9d1d9', lineHeight: 1.5, marginBottom: 4 }}>
                    {workAssistLastSession.analysis ?? workAssistLastSession.repair_result ?? 'No analysis yet.'}
                  </div>

                  {workAssistLastSession.repair_skill_id && workAssistLastSession.status === 'repair_proposed' && (
                    <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                      <button
                        onClick={() => approveWorkAssist(workAssistLastSession.id)}
                        style={{
                          padding: '3px 10px', borderRadius: 4, fontSize: 10,
                          background: '#238636', color: '#fff', border: '1px solid #2ea043',
                          cursor: 'pointer',
                        }}
                      >
                        ✅ Run {workAssistLastSession.repair_skill_id}
                      </button>
                      <button
                        onClick={() => dismissWorkAssist(workAssistLastSession.id)}
                        style={{
                          padding: '3px 8px', borderRadius: 4, fontSize: 10,
                          background: '#21262d', color: '#8b949e', border: '1px solid #30363d',
                          cursor: 'pointer',
                        }}
                      >
                        Dismiss
                      </button>
                    </div>
                  )}

                  {workAssistLastSession.repair_result && (
                    <div style={{
                      marginTop: 4, fontSize: 10,
                      color: workAssistLastSession.repair_success ? '#3fb950' : '#f85149',
                    }}>
                      {workAssistLastSession.repair_success ? '✅' : '❌'} {workAssistLastSession.repair_result}
                    </div>
                  )}
                </div>
              )}

              {/* Session history */}
              {workAssistSessions.length > 0 && (
                <div>
                  <div style={{ fontSize: 9, color: '#444', marginBottom: 4 }}>Recent sessions:</div>
                  {workAssistSessions.slice(0, 5).map(session => (
                    <div
                      key={session.id}
                      onClick={() => setWorkAssistLastSession(session)}
                      style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        padding: '2px 6px', borderRadius: 3, marginBottom: 2,
                        background: '#0d1117', border: '1px solid #21262d',
                        cursor: 'pointer', fontSize: 9, color: '#6e7681',
                      }}
                    >
                      <span>
                        {session.category} — {session.status.replace(/_/g, ' ')}
                      </span>
                      <span>
                        {session.repair_success === true ? '✅' : session.repair_success === false ? '❌' : ''}
                        {' '}{session.created_at.slice(11, 16)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Voice commands hint */}
              <div style={{ marginTop: 6, fontSize: 9, color: '#444', lineHeight: 1.6 }}>
                Say: "diagnose DNS" · "why is my printer offline" · "diagnose network"<br />
                "check my disk health" · "system health check"
              </div>
            </div>
          )}
        </section>

        {/* D6: Document Generator panel */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
        }}>
          <div
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              cursor: 'pointer', userSelect: 'none',
            }}
            onClick={() => {
              setShowDocGen(v => !v);
              if (!showDocGen) loadDocGenHistory();
            }}
          >
            <span style={{ fontWeight: 600, color: '#8b949e', fontSize: 11 }}>📝 Document Generator</span>
            <span style={{ fontSize: 10, color: '#444' }}>{showDocGen ? '▲' : '▼'}</span>
          </div>

          {showDocGen && (
            <div style={{ marginTop: 8 }}>

              {/* Topic input */}
              <div style={{ marginBottom: 6 }}>
                <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 2 }}>Topic / title:</div>
                <input
                  type="text"
                  value={docGenTopic}
                  onChange={e => setDocGenTopic(e.target.value)}
                  placeholder="e.g. Summary of dairy industry trends"
                  style={{
                    width: '100%', boxSizing: 'border-box',
                    padding: '4px 6px', borderRadius: 4, fontSize: 10,
                    background: '#161b22', border: '1px solid #30363d',
                    color: '#c9d1d9', outline: 'none',
                  }}
                />
              </div>

              {/* Source directory */}
              <div style={{ marginBottom: 6 }}>
                <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 2 }}>
                  Source directory (path to folder with .txt / .md files):
                </div>
                <input
                  type="text"
                  value={docGenDir}
                  onChange={e => setDocGenDir(e.target.value)}
                  placeholder="e.g. C:\Users\Doug\Documents\Research"
                  style={{
                    width: '100%', boxSizing: 'border-box',
                    padding: '4px 6px', borderRadius: 4, fontSize: 10,
                    background: '#161b22', border: '1px solid #30363d',
                    color: '#c9d1d9', outline: 'none',
                  }}
                />
              </div>

              {/* Format + Generate button */}
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 }}>
                <select
                  value={docGenFormat}
                  onChange={e => setDocGenFormat(e.target.value as 'md' | 'txt')}
                  style={{
                    padding: '3px 6px', borderRadius: 4, fontSize: 10,
                    background: '#161b22', border: '1px solid #30363d',
                    color: '#c9d1d9',
                  }}
                >
                  <option value="md">Markdown (.md)</option>
                  <option value="txt">Plain Text (.txt)</option>
                </select>
                <button
                  onClick={runDocGen}
                  disabled={docGenRunning}
                  style={{
                    flex: 1, padding: '4px 8px', borderRadius: 4, fontSize: 10,
                    background: docGenRunning ? '#21262d' : '#1f6feb',
                    color: docGenRunning ? '#6e7681' : '#fff',
                    border: '1px solid #388bfd',
                    cursor: docGenRunning ? 'not-allowed' : 'pointer',
                  }}
                >
                  {docGenRunning ? '⏳ Generating…' : '✍️ Generate Document'}
                </button>
              </div>

              {/* Last draft result */}
              {docGenLastDraft && (
                <div style={{
                  background: '#161b22', borderRadius: 5, padding: '6px 8px',
                  border: `1px solid ${
                    docGenLastDraft.status === 'done' ? '#238636'
                    : docGenLastDraft.status === 'failed' ? '#da3633'
                    : '#21262d'
                  }`,
                  marginBottom: 8,
                }}>
                  <div style={{ fontSize: 10, fontWeight: 600, color: '#8b949e', marginBottom: 4 }}>
                    {docGenLastDraft.status === 'done' ? '✅' : docGenLastDraft.status === 'failed' ? '❌' : '⏳'}
                    {' '}{docGenLastDraft.topic}
                  </div>

                  {docGenLastDraft.status === 'done' && (
                    <>
                      <div style={{ fontSize: 9, color: '#6e7681', marginBottom: 4 }}>
                        {docGenLastDraft.word_count ?? 0} words · {docGenLastDraft.files_read.length} file{docGenLastDraft.files_read.length !== 1 ? 's' : ''} read
                      </div>
                      {docGenLastDraft.output_path && (
                        <div style={{ fontSize: 9, color: '#3fb950', marginBottom: 4, wordBreak: 'break-all' }}>
                          📁 {docGenLastDraft.output_path}
                        </div>
                      )}
                      <button
                        onClick={() => openDraft(docGenLastDraft.id)}
                        style={{
                          padding: '3px 8px', borderRadius: 4, fontSize: 10,
                          background: '#238636', color: '#fff', border: '1px solid #2ea043',
                          cursor: 'pointer',
                        }}
                      >
                        📂 Open File
                      </button>
                    </>
                  )}

                  {docGenLastDraft.status === 'failed' && docGenLastDraft.error_message && (
                    <div style={{ fontSize: 9, color: '#f85149' }}>
                      {docGenLastDraft.error_message}
                    </div>
                  )}
                </div>
              )}

              {/* Draft history */}
              {docGenHistory.length > 0 && (
                <div>
                  <div style={{ fontSize: 9, color: '#444', marginBottom: 4 }}>Recent drafts:</div>
                  {docGenHistory.slice(0, 5).map(draft => (
                    <div
                      key={draft.id}
                      style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        padding: '2px 6px', borderRadius: 3, marginBottom: 2,
                        background: '#0d1117', border: '1px solid #21262d',
                        fontSize: 9, color: '#6e7681',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                        {draft.status === 'done' ? '✅' : draft.status === 'failed' ? '❌' : '⏳'}{' '}
                        {draft.topic}
                      </span>
                      <span style={{ marginLeft: 6, flexShrink: 0 }}>
                        {draft.word_count ? `${draft.word_count}w` : ''}{' '}
                        {draft.status === 'done' && (
                          <button
                            onClick={() => openDraft(draft.id)}
                            style={{
                              padding: '1px 5px', borderRadius: 3, fontSize: 9,
                              background: '#161b22', color: '#8b949e',
                              border: '1px solid #30363d', cursor: 'pointer',
                            }}
                          >
                            Open
                          </button>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Voice hint */}
              <div style={{ marginTop: 6, fontSize: 9, color: '#444', lineHeight: 1.6 }}>
                Say: "write a paper" · "draft a document" · "generate a report"<br />
                Supported sources: .txt, .md files. Output saved to ~/Documents/DugBee_Drafts/
              </div>
            </div>
          )}
        </section>

        {/* D8: Meeting Conductor panel */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
        }}>
          <div
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              cursor: 'pointer', userSelect: 'none',
            }}
            onClick={() => {
              setShowMeeting(v => !v);
              if (!showMeeting) loadMeetings();
            }}
          >
            <span style={{ fontWeight: 600, color: '#8b949e', fontSize: 11 }}>
              🏛️ Meeting Conductor
              {activeMeeting && <span style={{ marginLeft: 6, fontSize: 9, color: '#3fb950' }}>● LIVE</span>}
            </span>
            <span style={{ fontSize: 10, color: '#444' }}>{showMeeting ? '▲' : '▼'}</span>
          </div>

          {showMeeting && (
            <div style={{ marginTop: 8 }}>

              {/* Active meeting banner */}
              {activeMeeting && (
                <div style={{
                  background: '#161b22', borderRadius: 5, padding: '6px 8px',
                  border: '1px solid #3fb950', marginBottom: 8,
                }}>
                  <div style={{ fontSize: 10, fontWeight: 600, color: '#3fb950', marginBottom: 3 }}>
                    ● Active — {activeMeeting.objective}
                  </div>
                  <div style={{ fontSize: 9, color: '#6e7681', marginBottom: 6 }}>
                    {activeMeeting.agents.join(' + ')} · {activeMeeting.turn_count} turns
                  </div>
                  {/* Transcript preview */}
                  {activeMeeting.transcript.slice(-3).map((turn, i) => (
                    <div key={i} style={{ fontSize: 9, color: '#c9d1d9', marginBottom: 2 }}>
                      <span style={{ color: '#8b949e' }}>{turn.speaker}: </span>
                      {turn.content.length > 80 ? turn.content.slice(0, 80) + '…' : turn.content}
                    </div>
                  ))}
                  <button
                    onClick={() => endMeeting(activeMeeting.id)}
                    disabled={meetingEnding}
                    style={{
                      marginTop: 6, padding: '3px 10px', borderRadius: 4, fontSize: 10,
                      background: meetingEnding ? '#21262d' : '#da3633',
                      color: '#fff', border: '1px solid #f85149',
                      cursor: meetingEnding ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {meetingEnding ? '⏳ Generating summary…' : '🏁 End Meeting'}
                  </button>
                </div>
              )}

              {/* Start new meeting form (only when no active meeting) */}
              {!activeMeeting && (
                <div>
                  <div style={{ marginBottom: 5 }}>
                    <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 2 }}>Meeting objective:</div>
                    <input
                      type="text"
                      value={meetingObjective}
                      onChange={e => setMeetingObjective(e.target.value)}
                      placeholder="e.g. Design the More AI deployment architecture"
                      style={{
                        width: '100%', boxSizing: 'border-box',
                        padding: '4px 6px', borderRadius: 4, fontSize: 10,
                        background: '#161b22', border: '1px solid #30363d',
                        color: '#c9d1d9', outline: 'none',
                      }}
                    />
                  </div>

                  <div style={{ marginBottom: 6 }}>
                    <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 2 }}>Agents:</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {(['claude', 'chatgpt', 'ollama:llama3'] as const).map(agentId => {
                        const label = agentId === 'claude' ? '🟣 Claude' : agentId === 'chatgpt' ? '🟢 ChatGPT' : '🔵 Local';
                        const selected = meetingAgents.includes(agentId);
                        return (
                          <button
                            key={agentId}
                            onClick={() => setMeetingAgents(prev =>
                              selected ? prev.filter(a => a !== agentId) : [...prev, agentId]
                            )}
                            style={{
                              padding: '2px 7px', borderRadius: 4, fontSize: 9,
                              background: selected ? '#1f6feb' : '#161b22',
                              color: selected ? '#fff' : '#6e7681',
                              border: `1px solid ${selected ? '#388bfd' : '#30363d'}`,
                              cursor: 'pointer',
                            }}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    onClick={startMeeting}
                    disabled={meetingStarting}
                    style={{
                      width: '100%', padding: '4px 8px', borderRadius: 4, fontSize: 10,
                      background: meetingStarting ? '#21262d' : '#1f6feb',
                      color: meetingStarting ? '#6e7681' : '#fff',
                      border: '1px solid #388bfd',
                      cursor: meetingStarting ? 'not-allowed' : 'pointer',
                      marginBottom: 8,
                    }}
                  >
                    {meetingStarting ? '⏳ Assembling…' : '🏛️ Assemble the Room'}
                  </button>
                </div>
              )}

              {/* Recent meetings */}
              {meetings.filter(m => m.status === 'ended').slice(0, 3).map(m => (
                <div
                  key={m.id}
                  style={{
                    background: '#0d1117', borderRadius: 4, padding: '4px 6px',
                    border: '1px solid #21262d', marginBottom: 3, fontSize: 9, color: '#6e7681',
                  }}
                >
                  <div style={{ color: '#8b949e', marginBottom: 2 }}>
                    🏁 {m.objective.length > 40 ? m.objective.slice(0, 40) + '…' : m.objective}
                  </div>
                  {m.summary && (
                    <div style={{ color: '#6e7681' }}>
                      {m.summary.length > 100 ? m.summary.slice(0, 100) + '…' : m.summary}
                    </div>
                  )}
                  {m.summary_doc_path && (
                    <div style={{ color: '#3fb950', marginTop: 2 }}>📁 Summary saved</div>
                  )}
                </div>
              ))}

              {/* Voice hint */}
              <div style={{ marginTop: 6, fontSize: 9, color: '#444', lineHeight: 1.6 }}>
                Say: "assemble the room" · "start a meeting with Claude and ChatGPT"<br />
                Say "end meeting" when done — DugBee generates a summary doc
              </div>
            </div>
          )}
        </section>

        {/* D10: Ambient Operational Intelligence panel */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
        }}>
          <div
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              cursor: 'pointer', userSelect: 'none',
            }}
            onClick={() => {
              setShowAmbient(v => !v);
              if (!showAmbient) loadAmbientPacket();
            }}
          >
            <span style={{ fontWeight: 600, color: '#8b949e', fontSize: 11 }}>
              🌐 Ambient Intelligence
              {ambientPacket?.config.enabled && (
                <span style={{ color: '#3fb950', fontSize: 9, marginLeft: 5, fontWeight: 400 }}>● active</span>
              )}
              {(ambientPacket?.unread_count ?? 0) > 0 && (
                <span style={{
                  marginLeft: 5, background: '#f85149', color: '#fff',
                  borderRadius: 8, padding: '0px 5px', fontSize: 9, fontWeight: 700,
                }}>
                  {ambientPacket!.unread_count}
                </span>
              )}
            </span>
            <span style={{ fontSize: 10, color: '#444' }}>{showAmbient ? '▲' : '▼'}</span>
          </div>

          {showAmbient && (
            <div style={{ marginTop: 8 }}>

              {/* Catch me up button */}
              <button
                onClick={catchMeUp}
                disabled={ambientSituationLoading}
                style={{
                  width: '100%', padding: '5px 8px', borderRadius: 4, fontSize: 11,
                  background: ambientSituationLoading ? '#21262d' : '#1f6feb',
                  color: '#fff', border: '1px solid #388bfd',
                  cursor: ambientSituationLoading ? 'default' : 'pointer',
                  fontWeight: 600, marginBottom: 8,
                }}
              >
                {ambientSituationLoading ? '🌐 Synthesizing situation…' : '🎯 Catch me up'}
              </button>

              {/* Situation summary */}
              {ambientSituation && (
                <div style={{
                  background: '#161b22', borderRadius: 5, padding: '7px 9px',
                  border: '1px solid #388bfd', fontSize: 11, color: '#e6edf3',
                  lineHeight: 1.6, marginBottom: 8, whiteSpace: 'pre-wrap',
                }}>
                  🌐 {ambientSituation}
                </div>
              )}

              {/* Config toggles */}
              {ambientPacket && (
                <div style={{ marginBottom: 8 }}>
                  <div style={{ fontSize: 9, color: '#6e7681', marginBottom: 4, fontWeight: 600 }}>
                    CONTEXT SOURCES {ambientConfigLoading ? '(saving…)' : ''}
                  </div>
                  {([
                    ['enabled',          '🌐 Ambient intelligence', 'Master switch'],
                    ['inject_screen',    '🖥️ Screen context (D9)',  'Current app awareness'],
                    ['inject_meeting',   '🏛️ Active meeting (D8)',  'Meeting objective + turns'],
                    ['inject_work_assist','🔧 Work assist (D5)',     'Last diagnostic session'],
                    ['inject_briefings', '📬 Briefings (D3)',       'Unread agent briefings'],
                  ] as [keyof AmbientConfig, string, string][]).map(([field, label, desc]) => (
                    <div
                      key={field}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        padding: '2px 0', borderBottom: '1px solid #161b22',
                      }}
                    >
                      <div>
                        <span style={{ fontSize: 10, color: '#8b949e' }}>{label}</span>
                        <span style={{ fontSize: 9, color: '#444', marginLeft: 4 }}>{desc}</span>
                      </div>
                      <button
                        onClick={() => toggleAmbientFlag(field, !ambientPacket.config[field])}
                        disabled={ambientConfigLoading}
                        style={{
                          padding: '1px 6px', borderRadius: 8, fontSize: 9,
                          background: ambientPacket.config[field] ? '#238636' : '#21262d',
                          color: ambientPacket.config[field] ? '#fff' : '#6e7681',
                          border: `1px solid ${ambientPacket.config[field] ? '#2ea043' : '#30363d'}`,
                          cursor: 'pointer', minWidth: 34,
                        }}
                      >
                        {ambientPacket.config[field] ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Active context cards */}
              {ambientPacket && (
                <div style={{ display: 'grid', gap: 4 }}>
                  {/* Screen */}
                  {ambientPacket.screen && (
                    <div style={{
                      background: '#161b22', borderRadius: 4, padding: '4px 6px',
                      border: '1px solid #21262d', fontSize: 9,
                    }}>
                      <span style={{ color: '#58a6ff' }}>🖥️ {ambientPacket.screen.app_name}</span>
                      {ambientPacket.screen.playbook_id && (
                        <span style={{ color: '#3fb950', marginLeft: 4 }}>✓ playbook</span>
                      )}
                      {ambientPacket.screen.window_title && (
                        <div style={{ color: '#6e7681', marginTop: 1 }}>
                          {ambientPacket.screen.window_title.length > 50
                            ? ambientPacket.screen.window_title.slice(0, 50) + '…'
                            : ambientPacket.screen.window_title}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Meeting */}
                  {ambientPacket.active_meeting && (
                    <div style={{
                      background: '#161b22', borderRadius: 4, padding: '4px 6px',
                      border: '1px solid #21262d', fontSize: 9,
                    }}>
                      <span style={{ color: '#f59e0b' }}>🏛️ Meeting active</span>
                      <span style={{ color: '#6e7681', marginLeft: 4 }}>
                        {ambientPacket.active_meeting.turn_count} turns
                      </span>
                      <div style={{ color: '#8b949e', marginTop: 1 }}>
                        {ambientPacket.active_meeting.objective.length > 60
                          ? ambientPacket.active_meeting.objective.slice(0, 60) + '…'
                          : ambientPacket.active_meeting.objective}
                      </div>
                    </div>
                  )}

                  {/* Work Assist */}
                  {ambientPacket.last_work_assist && (
                    <div style={{
                      background: '#161b22', borderRadius: 4, padding: '4px 6px',
                      border: '1px solid #21262d', fontSize: 9,
                    }}>
                      <span style={{ color: '#d29922' }}>🔧 {ambientPacket.last_work_assist.category}</span>
                      <span style={{
                        marginLeft: 4, color: ambientPacket.last_work_assist.repair_success === true
                          ? '#3fb950' : ambientPacket.last_work_assist.repair_success === false
                          ? '#f85149' : '#6e7681',
                      }}>
                        {ambientPacket.last_work_assist.repair_success === true ? '✓ fixed'
                          : ambientPacket.last_work_assist.repair_success === false ? '✗ failed'
                          : ambientPacket.last_work_assist.status}
                      </span>
                    </div>
                  )}

                  {/* Briefings */}
                  {ambientPacket.unread_count > 0 && (
                    <div style={{
                      background: '#161b22', borderRadius: 4, padding: '4px 6px',
                      border: '1px solid #21262d', fontSize: 9,
                    }}>
                      <span style={{ color: '#f85149', fontWeight: 600 }}>
                        📬 {ambientPacket.unread_count} unread briefing{ambientPacket.unread_count !== 1 ? 's' : ''}
                      </span>
                      {ambientPacket.unread_briefings.slice(0, 2).map((b, i) => (
                        <div key={i} style={{ color: '#8b949e', marginTop: 1 }}>
                          {b.action_needed ? '⚡ ' : '· '}{b.summary.length > 60 ? b.summary.slice(0, 60) + '…' : b.summary}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Empty state */}
                  {!ambientPacket.screen && !ambientPacket.active_meeting
                    && !ambientPacket.last_work_assist && ambientPacket.unread_count === 0 && (
                    <div style={{ color: '#444', fontSize: 9, textAlign: 'center', padding: '6px 0' }}>
                      No active context detected — start a meeting, run a diagnostic, or open a known app.
                    </div>
                  )}
                </div>
              )}

              {/* Voice hint */}
              <div style={{ marginTop: 7, fontSize: 9, color: '#444', lineHeight: 1.6 }}>
                Say: "catch me up" · "where was I?" · "what's the situation?"<br />
                DugBee synthesizes screen + meeting + diagnostic + briefings into one spoken summary
              </div>
            </div>
          )}
        </section>

        {/* D9: Screen Context panel */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
        }}>
          <div
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              cursor: 'pointer', userSelect: 'none',
            }}
            onClick={() => {
              setShowScreen(v => !v);
              if (!showScreen) refreshScreenContext();
            }}
          >
            <span style={{ fontWeight: 600, color: '#8b949e', fontSize: 11 }}>🖥️ Screen Context</span>
            <span style={{ fontSize: 10, color: '#444' }}>{showScreen ? '▲' : '▼'}</span>
          </div>

          {showScreen && (
            <div style={{ marginTop: 8 }}>

              {/* Refresh button + observe mode selector */}
              <div style={{ display: 'flex', gap: 5, marginBottom: 7, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  onClick={refreshScreenContext}
                  disabled={screenLoading}
                  style={{
                    padding: '2px 8px', borderRadius: 4, fontSize: 10,
                    background: '#1f6feb', color: '#fff',
                    border: '1px solid #388bfd', cursor: 'pointer',
                  }}
                >
                  {screenLoading ? '⟳ Reading…' : '⟳ Read Screen'}
                </button>
                {(['observe_only', 'suggest', 'assisted', 'guided'] as const).map(m => (
                  <button
                    key={m}
                    onClick={() => setObserveMode(m)}
                    style={{
                      padding: '2px 6px', borderRadius: 4, fontSize: 9,
                      background: screenCtx?.observe_mode === m ? '#21262d' : 'transparent',
                      color: screenCtx?.observe_mode === m ? '#f0f6fc' : '#6e7681',
                      border: `1px solid ${screenCtx?.observe_mode === m ? '#388bfd' : '#30363d'}`,
                      cursor: 'pointer',
                    }}
                  >
                    {m.replace('_', ' ')}
                  </button>
                ))}
              </div>

              {/* Active window + app name */}
              {screenCtx && (
                <div style={{
                  background: '#161b22', borderRadius: 5, padding: '7px 8px',
                  border: '1px solid #30363d', marginBottom: 6,
                }}>
                  <div style={{ color: '#58a6ff', fontWeight: 600, fontSize: 11, marginBottom: 3 }}>
                    {screenCtx.app_name}
                    {screenCtx.playbook_id && (
                      <span style={{ color: '#3fb950', fontSize: 9, marginLeft: 5, fontWeight: 400 }}>
                        ✓ playbook matched
                      </span>
                    )}
                  </div>
                  {screenCtx.active_window.window_title && (
                    <div style={{ color: '#6e7681', fontSize: 9, marginBottom: 4 }}>
                      {screenCtx.active_window.window_title.length > 60
                        ? screenCtx.active_window.window_title.slice(0, 60) + '…'
                        : screenCtx.active_window.window_title}
                    </div>
                  )}
                  <div style={{ color: '#8b949e', fontSize: 10, lineHeight: 1.5 }}>
                    {screenCtx.dugbee_tip}
                  </div>

                  {/* Can help with */}
                  {screenCtx.can_help_with.length > 0 && (
                    <div style={{ marginTop: 6 }}>
                      <div style={{ color: '#3fb950', fontSize: 9, fontWeight: 600, marginBottom: 2 }}>
                        I can help with:
                      </div>
                      {screenCtx.can_help_with.slice(0, 5).map((item, i) => (
                        <div key={i} style={{ color: '#8b949e', fontSize: 9 }}>• {item}</div>
                      ))}
                    </div>
                  )}

                  {/* Hard-blocked (only show if any) */}
                  {screenCtx.hard_blocked.length > 0 && (
                    <div style={{ marginTop: 5 }}>
                      <div style={{ color: '#f85149', fontSize: 9, fontWeight: 600, marginBottom: 2 }}>
                        Never suggested:
                      </div>
                      {screenCtx.hard_blocked.slice(0, 3).map((item, i) => (
                        <div key={i} style={{ color: '#6e7681', fontSize: 9 }}>✗ {item}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Ask about this */}
              <div style={{ display: 'flex', gap: 4, marginBottom: 5 }}>
                <input
                  value={screenQuestion}
                  onChange={e => setScreenQuestion(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && askAboutScreen()}
                  placeholder='Ask DugBee about this app…'
                  style={{
                    flex: 1, padding: '3px 6px', borderRadius: 4, fontSize: 10,
                    background: '#0d1117', color: '#f0f6fc',
                    border: '1px solid #30363d', outline: 'none',
                  }}
                />
                <button
                  onClick={askAboutScreen}
                  disabled={screenAsking || !screenQuestion.trim()}
                  style={{
                    padding: '3px 8px', borderRadius: 4, fontSize: 10,
                    background: screenAsking ? '#21262d' : '#1f6feb',
                    color: '#fff', border: '1px solid #388bfd', cursor: 'pointer',
                  }}
                >
                  {screenAsking ? '…' : 'Ask'}
                </button>
              </div>

              {/* Answer */}
              {screenAnswer && (
                <div style={{
                  background: '#161b22', borderRadius: 5, padding: '6px 8px',
                  border: '1px solid #30363d', fontSize: 10, color: '#8b949e',
                  lineHeight: 1.5, whiteSpace: 'pre-wrap',
                }}>
                  {screenAnswer}
                </div>
              )}

              {/* Voice hint */}
              <div style={{ marginTop: 6, fontSize: 9, color: '#444', lineHeight: 1.6 }}>
                Say: "what am I looking at?" · "what app is this?" · "screen context"<br />
                Say "set observe mode suggest" to get proactive tips
              </div>
            </div>
          )}
        </section>

        {/* D7: Campaign Manager panel */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
        }}>
          <div
            style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              cursor: 'pointer', userSelect: 'none',
            }}
            onClick={() => {
              setShowCampaigns(v => !v);
              if (!showCampaigns) loadCampaigns();
            }}
          >
            <span style={{ fontWeight: 600, color: '#8b949e', fontSize: 11 }}>📣 Campaign Manager</span>
            <span style={{ fontSize: 10, color: '#444' }}>{showCampaigns ? '▲' : '▼'}</span>
          </div>

          {showCampaigns && (
            <div style={{ marginTop: 8 }}>

              {/* New campaign toggle */}
              <button
                onClick={() => setShowNewCampaign(v => !v)}
                style={{
                  padding: '3px 8px', borderRadius: 4, fontSize: 10,
                  background: showNewCampaign ? '#21262d' : '#1f6feb',
                  color: showNewCampaign ? '#8b949e' : '#fff',
                  border: '1px solid #388bfd', cursor: 'pointer', marginBottom: 8,
                }}
              >
                {showNewCampaign ? '✕ Cancel' : '＋ New Campaign'}
              </button>

              {/* New campaign form */}
              {showNewCampaign && (
                <div style={{
                  background: '#161b22', borderRadius: 5, padding: '8px',
                  border: '1px solid #30363d', marginBottom: 8,
                }}>
                  <div style={{ display: 'grid', gap: 5 }}>
                    {[
                      ['Campaign name', newCampName, (v: string) => setNewCampName(v), 'e.g. More AI Weekly'],
                      ['Topic seed', newCampTopic, (v: string) => setNewCampTopic(v), 'e.g. More AI productivity features'],
                    ].map(([label, val, set, ph]) => (
                      <div key={label as string}>
                        <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 1 }}>{label as string}:</div>
                        <input
                          type="text"
                          value={val as string}
                          onChange={e => (set as (v: string) => void)(e.target.value)}
                          placeholder={ph as string}
                          style={{
                            width: '100%', boxSizing: 'border-box',
                            padding: '3px 6px', borderRadius: 4, fontSize: 10,
                            background: '#0d1117', border: '1px solid #30363d',
                            color: '#c9d1d9', outline: 'none',
                          }}
                        />
                      </div>
                    ))}

                    <div style={{ display: 'flex', gap: 6 }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 1 }}>Platform:</div>
                        <select
                          value={newCampPlatform}
                          onChange={e => setNewCampPlatform(e.target.value as 'linkedin' | 'twitter' | 'reddit')}
                          style={{ width: '100%', padding: '3px 4px', borderRadius: 4, fontSize: 10, background: '#0d1117', border: '1px solid #30363d', color: '#c9d1d9' }}
                        >
                          <option value="linkedin">LinkedIn</option>
                          <option value="twitter">Twitter</option>
                          <option value="reddit">Reddit</option>
                        </select>
                      </div>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 1 }}>Trust level:</div>
                        <select
                          value={newCampTrust}
                          onChange={e => setNewCampTrust(e.target.value as 'draft_only' | 'assisted' | 'trusted' | 'autonomous')}
                          style={{ width: '100%', padding: '3px 4px', borderRadius: 4, fontSize: 10, background: '#0d1117', border: '1px solid #30363d', color: '#c9d1d9' }}
                        >
                          <option value="draft_only">Draft Only</option>
                          <option value="assisted">Assisted</option>
                          <option value="trusted">Trusted</option>
                          <option value="autonomous">Autonomous</option>
                        </select>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 6 }}>
                      <div>
                        <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 1 }}>Every (hrs):</div>
                        <input type="number" value={newCampFreq} onChange={e => setNewCampFreq(Number(e.target.value))} min={1} max={168}
                          style={{ width: 56, padding: '3px 4px', borderRadius: 4, fontSize: 10, background: '#0d1117', border: '1px solid #30363d', color: '#c9d1d9' }} />
                      </div>
                      <div>
                        <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 1 }}>Max posts:</div>
                        <input type="number" value={newCampMaxPosts} onChange={e => setNewCampMaxPosts(Number(e.target.value))} min={1} max={100}
                          style={{ width: 56, padding: '3px 4px', borderRadius: 4, fontSize: 10, background: '#0d1117', border: '1px solid #30363d', color: '#c9d1d9' }} />
                      </div>
                      <div>
                        <div style={{ fontSize: 9, color: '#8b949e', marginBottom: 1 }}>Max words:</div>
                        <input type="number" value={newCampMaxWords} onChange={e => setNewCampMaxWords(Number(e.target.value))} min={10} max={500}
                          style={{ width: 56, padding: '3px 4px', borderRadius: 4, fontSize: 10, background: '#0d1117', border: '1px solid #30363d', color: '#c9d1d9' }} />
                      </div>
                    </div>

                    <button
                      onClick={createCampaign}
                      style={{
                        padding: '4px 8px', borderRadius: 4, fontSize: 10,
                        background: '#1f6feb', color: '#fff', border: '1px solid #388bfd',
                        cursor: 'pointer', marginTop: 4,
                      }}
                    >
                      📣 Create Campaign
                    </button>
                  </div>
                </div>
              )}

              {/* Campaign list */}
              {campaigns.length === 0 ? (
                <div style={{ fontSize: 10, color: '#444' }}>No campaigns yet. Create one above.</div>
              ) : (
                campaigns.map(camp => (
                  <div
                    key={camp.id}
                    style={{
                      borderRadius: 5, padding: '5px 7px', marginBottom: 5,
                      background: selectedCampaign?.id === camp.id ? '#161b22' : '#0d1117',
                      border: `1px solid ${
                        selectedCampaign?.id === camp.id ? '#388bfd'
                        : camp.status === 'active' ? '#21262d'
                        : '#21262d'
                      }`,
                      cursor: 'pointer',
                    }}
                    onClick={async () => {
                      setSelectedCampaign(camp);
                      await loadCampaignPosts(camp.id);
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 10, fontWeight: 600, color: '#c9d1d9' }}>
                        {camp.platform === 'linkedin' ? '💼' : camp.platform === 'twitter' ? '🐦' : '🤖'}
                        {' '}{camp.name}
                      </span>
                      <span style={{
                        fontSize: 9, padding: '1px 5px', borderRadius: 8,
                        background: camp.status === 'active' ? '#238636' : camp.status === 'paused' ? '#d29922' : '#da3633',
                        color: '#fff',
                      }}>
                        {camp.status}
                      </span>
                    </div>
                    <div style={{ fontSize: 9, color: '#6e7681', marginTop: 2 }}>
                      {camp.posts_drafted}/{camp.max_posts || '∞'} posts · every {camp.frequency_hours}h · {camp.trust_level.replace('_', ' ')}
                    </div>

                    {/* Selected campaign actions + posts */}
                    {selectedCampaign?.id === camp.id && (
                      <div style={{ marginTop: 8 }}>
                        {/* Action buttons */}
                        <div style={{ display: 'flex', gap: 5, marginBottom: 6, flexWrap: 'wrap' }}>
                          <button
                            onClick={e => { e.stopPropagation(); draftNextPost(camp.id); }}
                            disabled={campaignDrafting || camp.status !== 'active'}
                            style={{
                              padding: '2px 7px', borderRadius: 4, fontSize: 9,
                              background: campaignDrafting ? '#21262d' : '#1f6feb',
                              color: '#fff', border: '1px solid #388bfd',
                              cursor: campaignDrafting ? 'not-allowed' : 'pointer',
                            }}
                          >
                            {campaignDrafting ? '⏳ Drafting…' : '✍️ Draft Next'}
                          </button>
                          {camp.status === 'active' && (
                            <button
                              onClick={async e => { e.stopPropagation(); await invoke('campaign_pause', { campaignId: camp.id }).catch(() => {}); await loadCampaigns(); }}
                              style={{ padding: '2px 7px', borderRadius: 4, fontSize: 9, background: '#21262d', color: '#d29922', border: '1px solid #d29922', cursor: 'pointer' }}
                            >
                              ⏸ Pause
                            </button>
                          )}
                          {camp.status === 'paused' && (
                            <button
                              onClick={async e => { e.stopPropagation(); await invoke('campaign_resume', { campaignId: camp.id }).catch(() => {}); await loadCampaigns(); }}
                              style={{ padding: '2px 7px', borderRadius: 4, fontSize: 9, background: '#238636', color: '#fff', border: '1px solid #2ea043', cursor: 'pointer' }}
                            >
                              ▶ Resume
                            </button>
                          )}
                        </div>

                        {/* Post list */}
                        {campaignPosts.map(post => (
                          <div
                            key={post.id}
                            onClick={e => e.stopPropagation()}
                            style={{
                              background: '#0d1117', borderRadius: 4, padding: '5px 7px',
                              marginBottom: 4, border: `1px solid ${
                                post.status === 'pending_approval' ? '#d29922'
                                : post.status === 'approved' ? '#238636'
                                : post.status === 'rejected' ? '#da3633'
                                : '#21262d'
                              }`,
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                              <span style={{ fontSize: 9, color: '#8b949e' }}>
                                #{post.sequence_num} · {post.word_count ?? 0}w · {post.compliance_ok ? '✅' : '⚠️'}
                              </span>
                              <span style={{ fontSize: 9, color: post.status === 'pending_approval' ? '#d29922' : '#6e7681' }}>
                                {post.status.replace(/_/g, ' ')}
                              </span>
                            </div>
                            <div style={{ fontSize: 10, color: '#c9d1d9', lineHeight: 1.4, marginBottom: 4 }}>
                              {post.post_text.length > 160 ? post.post_text.slice(0, 160) + '…' : post.post_text}
                            </div>
                            {!post.compliance_ok && post.compliance_notes && (
                              <div style={{ fontSize: 9, color: '#f85149', marginBottom: 3 }}>
                                ⚠️ {post.compliance_notes}
                              </div>
                            )}
                            {post.status === 'pending_approval' && (
                              <div style={{ display: 'flex', gap: 5 }}>
                                <button
                                  onClick={() => approvePost(post.id, camp.id)}
                                  style={{ padding: '2px 7px', borderRadius: 4, fontSize: 9, background: '#238636', color: '#fff', border: '1px solid #2ea043', cursor: 'pointer' }}
                                >
                                  ✅ Approve
                                </button>
                                <button
                                  onClick={() => rejectPost(post.id, camp.id)}
                                  style={{ padding: '2px 7px', borderRadius: 4, fontSize: 9, background: '#21262d', color: '#f85149', border: '1px solid #da3633', cursor: 'pointer' }}
                                >
                                  ✕ Reject
                                </button>
                              </div>
                            )}
                            {post.status === 'approved' && (
                              <div style={{ fontSize: 9, color: '#3fb950' }}>
                                ✅ Approved — {post.approved_by === 'auto' ? 'auto-approved' : 'copy text and post manually'}
                              </div>
                            )}
                          </div>
                        ))}

                        {campaignPosts.length === 0 && (
                          <div style={{ fontSize: 9, color: '#444' }}>No posts yet. Click "Draft Next" to generate one.</div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}

              {/* Voice hint */}
              <div style={{ marginTop: 6, fontSize: 9, color: '#444', lineHeight: 1.6 }}>
                Say: "post on LinkedIn" · "LinkedIn campaign" · "start a campaign"
              </div>
            </div>
          )}
        </section>

        {/* Global voice commands hint */}
        <section style={{
          padding: '8px 10px', borderRadius: 7,
          background: '#0d1117', border: '1px solid #21262d',
          fontSize: 11, color: '#6e7681', lineHeight: 1.7,
        }}>
          <div style={{ fontWeight: 600, color: '#8b949e', marginBottom: 4 }}>Global voice commands:</div>
          <div>"stop" · "next" · "ask Claude [question]" · "ask ChatGPT [question]"</div>
          <div>"let me talk to Claude" · "back to DugBee" · "panel with Claude and ChatGPT"</div>
          <div>"end panel" · "what's in the news" · "where am I"</div>
        </section>

      </div>
    </div>
  );
}
