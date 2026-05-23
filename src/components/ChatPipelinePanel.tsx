// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Feature 1 — Chat Pipeline: Three-pane artifact view (Tab 2 — Plan)

import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';

// ─── Types ────────────────────────────────────────────────────────────────────

interface PipelineSession {
  id: string;
  title: string | null;
  source_chat_id: string | null;
  step1_transcript: string;
  status: string;
  locked_at: string | null;
  sent_at: string | null;
  created_at: string;
}

interface PipelineArtifact {
  id: string;
  session_id: string;
  step: number;
  artifact_type: string;
  content_md: string;
  content_hash: string;
  version: number;
  caused_by_msg: string | null;
  locked: boolean;
  created_at: string;
}

interface ArtifactPromptResult {
  session_id: string;
  step: number;
  artifact_type: string;
  system_prompt: string;
  user_prompt: string;
  title: string;
}

interface SimulationResult {
  simulation_id: string;
  session_id: string;
  task_count: number;
  approved: boolean;
  issues: string[];
  notes: string;
}

interface VersionDiff {
  step: number;
  current_version: number;
  locked_version: number;
  added_lines: string[];
  removed_lines: string[];
  unchanged_lines: number;
}

interface Props {
  session: PipelineSession;
  selectedModelIds: string[];   // from parent ChatWorkspace model selection
  onSendToChat: (text: string) => void;  // inject text into Tab 1 chat input
  onClose: () => void;
}

// ─── Pane width persistence ───────────────────────────────────────────────────

const WIDTHS_KEY = 'more_ai_plan_pane_widths';
function loadWidths(): [number, number, number] {
  try {
    const s = localStorage.getItem(WIDTHS_KEY);
    if (s) {
      const { roadmap, tasklist, handoff } = JSON.parse(s);
      if (roadmap && tasklist && handoff) return [roadmap, tasklist, handoff];
    }
  } catch {}
  return [33, 34, 33];
}
function saveWidths(w: [number, number, number]) {
  localStorage.setItem(WIDTHS_KEY, JSON.stringify({ roadmap: w[0], tasklist: w[1], handoff: w[2] }));
}

// ─── Step labels ─────────────────────────────────────────────────────────────

const STEP_META: Record<number, { label: string; file: string; desc: string }> = {
  2: { label: 'ROADMAP.md', file: 'ROADMAP.md', desc: 'Step 2 — What & Why' },
  3: { label: 'TASK_LIST.md', file: 'TASK_LIST.md', desc: 'Step 3 — Discrete Tasks' },
  4: { label: 'ORCHESTRATOR_INTAKE.md', file: 'ORCHESTRATOR_INTAKE.md', desc: 'Step 4 — Handoff Pack' },
};

// ─── Artifact Pane ───────────────────────────────────────────────────────────

interface PaneProps {
  step: number;
  sessionId: string;
  artifact: PipelineArtifact | null;
  generating: boolean;
  streamText: string;
  selectedModelIds: string[];
  onGenerated: (artifact: PipelineArtifact) => void;
  onSendToChat: (text: string) => void;
  onLocked: () => void;
}

function ArtifactPane({
  step, sessionId, artifact, generating, streamText,
  selectedModelIds, onGenerated, onSendToChat, onLocked,
}: PaneProps) {
  const meta = STEP_META[step];
  const [showDiff, setShowDiff] = useState(false);
  const [diff, setDiff] = useState<VersionDiff | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const content = generating ? streamText : (artifact?.content_md ?? '');
  const isEmpty = !generating && !content;

  async function handleGenerate() {
    setErr(''); setMsg('');
    if (!selectedModelIds.length) { setErr('Select a model in the chat to generate.'); return; }
    try {
      // get_artifact_prompt returns the specialized prompt for this step
      const promptData = await invoke<ArtifactPromptResult>('get_artifact_prompt', {
        sessionId, step,
      });
      // Tell parent to execute — parent handles streaming and calls save_artifact on done
      onGenerated({
        id: '',
        session_id: sessionId,
        step,
        artifact_type: meta.file,
        content_md: '',
        content_hash: '',
        version: 0,
        caused_by_msg: null,
        locked: false,
        created_at: '',
        // Attach prompt data for parent to use
        ...({ _promptData: promptData } as any),
      });
    } catch (e) { setErr(String(e)); }
  }

  async function handleSaveFile() {
    if (!content) return;
    try {
      const blob = new Blob([content], { type: 'text/markdown' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${meta.file.replace('.md', '')}_v${artifact?.version ?? 1}_${Date.now()}.md`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setErr(String(e)); }
  }

  async function handleCopy() {
    try { await navigator.clipboard.writeText(content); setMsg('Copied!'); setTimeout(() => setMsg(''), 2000); }
    catch (e) { setErr(String(e)); }
  }

  async function handleSendToChat() {
    try {
      const text = await invoke<string>('get_send_to_chat_text', { sessionId, step });
      onSendToChat(text);
      setMsg('Sent to chat!'); setTimeout(() => setMsg(''), 2000);
    } catch (e) { setErr(String(e)); }
  }

  async function handleLock() {
    try {
      await invoke<PipelineArtifact>('lock_artifact', { sessionId, step });
      onLocked();
      setMsg('Version locked.'); setTimeout(() => setMsg(''), 2000);
    } catch (e) { setErr(String(e)); }
  }

  async function handleCompare() {
    try {
      const d = await invoke<VersionDiff>('compare_artifact_versions', { sessionId, step });
      setDiff(d);
      setShowDiff(true);
    } catch (e) { setErr(String(e)); }
  }

  async function handleSendToConductorFiles() {
    if (!content) return;
    setErr('');
    try {
      const savePath = await saveDialog({
        defaultPath: meta.file,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
        title: `Save ${meta.label} to Conductor Files`,
      });
      if (!savePath) return;

      // Write file to disk
      await invoke('save_text_file', { path: savePath, content });

      // Register in IDE conductor files list
      const existing: Array<{ name: string; path: string }> = JSON.parse(
        localStorage.getItem('ide_conductor_files') ?? '[]',
      );
      const fileName = savePath.replace(/\\/g, '/').split('/').pop() ?? meta.file;
      if (!existing.some(f => f.path === savePath)) {
        existing.push({ name: fileName, path: savePath });
        localStorage.setItem('ide_conductor_files', JSON.stringify(existing));
      }

      setMsg(`✅ ${meta.label} added to IDE Conductor Files. Go to the IDE tab to continue.`);
      setTimeout(() => setMsg(''), 7000);
    } catch (e) { setErr(String(e)); }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', minWidth: 0 }}>
      {/* Pane header */}
      <div style={{ padding: '8px 12px', background: '#0f172a', borderBottom: '1px solid #1e293b', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <span style={{ fontWeight: 700, fontSize: '0.82rem', color: '#e2e8f0' }}>{meta.label}</span>
            {artifact?.locked && <span style={{ marginLeft: 6, fontSize: '0.68rem', color: '#4ade80' }}>🔒 LOCKED v{artifact.version}</span>}
            {artifact && !artifact.locked && <span style={{ marginLeft: 6, fontSize: '0.68rem', color: '#64748b' }}>v{artifact.version}</span>}
          </div>
          <span style={{ fontSize: '0.68rem', color: '#475569' }}>{meta.desc}</span>
        </div>
      </div>

      {/* Content area */}
      <div style={{ flex: 1, overflow: 'auto', padding: '12px', background: '#0d1117' }}>
        {isEmpty && !generating && (
          <div style={{ color: '#475569', fontSize: '0.8rem', textAlign: 'center', marginTop: 40 }}>
            <div style={{ fontSize: '1.5rem', marginBottom: 8 }}>
              {step === 2 ? '📋' : step === 3 ? '✅' : '📦'}
            </div>
            <p style={{ marginBottom: 12 }}>
              {step === 2 ? 'Generate the Roadmap from your planning conversation.'
                : step === 3 ? 'Generate the Task List from the Roadmap.'
                : 'Generate the Handoff Pack from Roadmap + Task List.'}
            </p>
            <button className="exec-btn" onClick={handleGenerate}>
              Generate {meta.label} →
            </button>
          </div>
        )}
        {(content || generating) && (
          <pre style={{
            fontFamily: 'monospace', fontSize: '0.72rem', color: '#cbd5e1',
            whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: 0,
            lineHeight: 1.6,
          }}>
            {content}
            {generating && <span style={{ color: '#fbbf24', animation: 'pulse 1s infinite' }}>▋</span>}
          </pre>
        )}
        {err && <p style={{ color: '#f87171', fontSize: '0.75rem', marginTop: 8 }}>{err}</p>}
        {msg && <p style={{ color: '#4ade80', fontSize: '0.75rem', marginTop: 8 }}>{msg}</p>}
      </div>

      {/* Diff view */}
      {showDiff && diff && (
        <div style={{ padding: '8px 12px', background: '#0f172a', borderTop: '1px solid #1e293b', maxHeight: 200, overflow: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
              v{diff.current_version} vs locked v{diff.locked_version === 0 ? 'none' : diff.locked_version}
            </span>
            <button style={{ fontSize: '0.68rem', color: '#64748b', background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setShowDiff(false)}>✕</button>
          </div>
          {diff.added_lines.slice(0, 20).map((l, i) => (
            <div key={`a${i}`} style={{ fontSize: '0.68rem', color: '#4ade80', fontFamily: 'monospace' }}>+ {l}</div>
          ))}
          {diff.removed_lines.slice(0, 20).map((l, i) => (
            <div key={`r${i}`} style={{ fontSize: '0.68rem', color: '#f87171', fontFamily: 'monospace' }}>− {l}</div>
          ))}
          <div style={{ fontSize: '0.65rem', color: '#475569', marginTop: 4 }}>{diff.unchanged_lines} unchanged lines</div>
        </div>
      )}

      {/* Pane controls */}
      {(content || generating) && (
        <div style={{ padding: '6px 10px', borderTop: '1px solid #1e293b', display: 'flex', gap: 6, flexWrap: 'wrap', background: '#0f172a', flexShrink: 0 }}>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={handleGenerate} disabled={generating}>
            {generating ? '⏳' : '↺ Regen'}
          </button>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={handleSaveFile}>Save MD</button>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={handleCopy}>Copy</button>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={handleSendToChat}>→ Chat</button>
          <button
            className="exec-btn exec-btn--outline exec-btn--sm"
            onClick={handleSendToConductorFiles}
            title="Save this file and add it to the IDE Conductor Files list"
            style={{ color: '#fbbf24', borderColor: 'rgba(251,191,36,0.4)' }}
          >
            📋 → IDE
          </button>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={handleLock} style={{ color: artifact?.locked ? '#4ade80' : undefined }}>
            {artifact?.locked ? '🔒 Locked' : 'Lock Ver'}
          </button>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={handleCompare}>Diff</button>
        </div>
      )}
    </div>
  );
}

// ─── Send-to-IDE Pane (replaces the redundant Handoff Pack pane) ─────────────

interface SendToIdePaneProps {
  roadmap: PipelineArtifact | null;
  taskList: PipelineArtifact | null;
}

function SendToIdePane({ roadmap, taskList }: SendToIdePaneProps) {
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [sending, setSending] = useState(false);

  const roadmapReady = !!(roadmap?.content_md);
  const taskListReady = !!(taskList?.content_md);
  const anyReady = roadmapReady || taskListReady;

  async function handleSend() {
    if (!anyReady) return;
    setSending(true); setErr('');
    try {
      const folder = await openDialog({
        directory: true,
        title: 'Choose folder to save Conductor Files',
      });
      if (!folder || Array.isArray(folder)) { setSending(false); return; }

      const results: Array<{ name: string; path: string }> = [];
      const toWrite: Array<{ name: string; content: string }> = [];
      if (roadmapReady)   toWrite.push({ name: 'ROADMAP.md',    content: roadmap!.content_md });
      if (taskListReady)  toWrite.push({ name: 'TASK_LIST.md',  content: taskList!.content_md });

      for (const f of toWrite) {
        const filePath = `${folder}/${f.name}`.replace(/\\/g, '/');
        await invoke('save_text_file', { path: filePath, content: f.content });
        results.push({ name: f.name, path: filePath });
      }

      const existing: Array<{ name: string; path: string }> = JSON.parse(
        localStorage.getItem('ide_conductor_files') ?? '[]',
      );
      for (const r of results) {
        if (!existing.some(f => f.path === r.path)) existing.push(r);
      }
      localStorage.setItem('ide_conductor_files', JSON.stringify(existing));

      setMsg(
        `✅ ${results.map(r => r.name).join(' + ')} saved and added to IDE Conductor Files.\n` +
        `Switch to the IDE tab → set up your Conductor in the model bar → start working.`,
      );
    } catch (e) { setErr(String(e)); }
    finally { setSending(false); }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Pane header */}
      <div style={{ padding: '8px 12px', background: '#0f172a', borderBottom: '1px solid #1e293b', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontWeight: 700, fontSize: '0.82rem', color: '#fbbf24' }}>📋 Send to IDE</span>
          <span style={{ fontSize: '0.68rem', color: '#475569' }}>Step 3 — Hand off to Conductor</span>
        </div>
      </div>

      {/* Body */}
      <div style={{ flex: 1, overflow: 'auto', padding: '16px 14px', background: '#0d1117', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <p style={{ fontSize: '0.75rem', color: '#94a3b8', margin: 0, lineHeight: 1.6 }}>
          Saves your plan files to a folder you choose and registers them as
          <strong style={{ color: '#fbbf24' }}> Conductor Files</strong> in the IDE.
          Only you and the Conductor can read them — sub-agents cannot.
        </p>
        <p style={{ fontSize: '0.71rem', color: '#fbbf24', margin: 0, lineHeight: 1.5, background: 'rgba(251,191,36,0.07)', border: '1px solid rgba(251,191,36,0.25)', borderRadius: 5, padding: '5px 8px' }}>
          ⚠️ <strong>Save OUTSIDE your project folder.</strong> If you save into the workspace directory, sub-agents can read these files via the project scan. Pick a separate folder (e.g. <code>Documents/ConductorPlans/</code>).
        </p>

        {/* File status */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
          {[
            { label: 'ROADMAP.md',   ready: roadmapReady },
            { label: 'TASK_LIST.md', ready: taskListReady },
          ].map(f => (
            <div key={f.label} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.78rem' }}>
              <span style={{ color: f.ready ? '#4ade80' : '#475569', fontSize: '0.9rem' }}>
                {f.ready ? '✅' : '⬜'}
              </span>
              <span style={{ color: f.ready ? '#e2e8f0' : '#475569' }}>{f.label}</span>
              {!f.ready && <span style={{ color: '#475569', fontSize: '0.68rem' }}>— generate first</span>}
            </div>
          ))}
        </div>

        {/* Big send button */}
        <button
          onClick={handleSend}
          disabled={!anyReady || sending}
          style={{
            marginTop: 12,
            padding: '10px 16px',
            background: anyReady ? 'rgba(251,191,36,0.12)' : 'rgba(255,255,255,0.03)',
            border: `1px solid ${anyReady ? 'rgba(251,191,36,0.5)' : '#1e293b'}`,
            borderRadius: 7,
            color: anyReady ? '#fbbf24' : '#475569',
            fontSize: '0.82rem',
            fontWeight: 600,
            cursor: anyReady ? 'pointer' : 'not-allowed',
            transition: 'background 0.15s, border-color 0.15s',
          }}
          onMouseEnter={e => { if (anyReady) (e.currentTarget.style.background = 'rgba(251,191,36,0.22)'); }}
          onMouseLeave={e => { if (anyReady) (e.currentTarget.style.background = 'rgba(251,191,36,0.12)'); }}
        >
          {sending ? '⏳ Saving…' : '📋 Send to IDE Conductor Files →'}
        </button>

        {err && <p style={{ color: '#f87171', fontSize: '0.75rem', margin: 0 }}>{err}</p>}
        {msg && (
          <p style={{ color: '#4ade80', fontSize: '0.75rem', margin: 0, whiteSpace: 'pre-line', lineHeight: 1.6 }}>
            {msg}
          </p>
        )}
      </div>
    </div>
  );
}

// ─── Draggable Separator ──────────────────────────────────────────────────────

interface SepProps {
  onDrag: (deltaX: number) => void;
}
function DragSep({ onDrag }: SepProps) {
  const dragging = useRef(false);
  const lastX = useRef(0);

  const onMouseDown = (e: React.MouseEvent) => {
    dragging.current = true;
    lastX.current = e.clientX;
    e.preventDefault();
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragging.current) return;
      onDrag(e.clientX - lastX.current);
      lastX.current = e.clientX;
    };
    const onUp = () => { dragging.current = false; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, [onDrag]);

  return (
    <div
      onMouseDown={onMouseDown}
      style={{
        width: 6, flexShrink: 0, cursor: 'col-resize',
        background: '#1e293b',
        transition: 'background 0.15s',
        userSelect: 'none',
      }}
      onMouseEnter={e => (e.currentTarget.style.background = '#334155')}
      onMouseLeave={e => (e.currentTarget.style.background = '#1e293b')}
    />
  );
}

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function ChatPipelinePanel({ session, selectedModelIds, onSendToChat, onClose }: Props) {
  const [artifacts, setArtifacts] = useState<Record<number, PipelineArtifact>>({});
  const [generatingStep, setGeneratingStep] = useState<number | null>(null);
  const [streamTexts, setStreamTexts] = useState<Record<number, string>>({ 2: '', 3: '' });
  const [widths, setWidths] = useState<[number, number, number]>(loadWidths);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<Record<string, unknown> | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  // Load existing artifacts on mount
  useEffect(() => {
    invoke<PipelineArtifact[]>('get_artifacts', { sessionId: session.id })
      .then(list => {
        const map: Record<number, PipelineArtifact> = {};
        for (const a of list) map[a.step] = a;
        setArtifacts(map);
      })
      .catch(() => {});
  }, [session.id]);

  // Handle generate trigger from ArtifactPane
  const handleGenerateTrigger = useCallback(async (stub: PipelineArtifact & { _promptData?: ArtifactPromptResult }) => {
    const promptData: ArtifactPromptResult | undefined = (stub as any)._promptData;
    if (!promptData) return;
    const step = promptData.step;

    setGeneratingStep(step);
    setStreamTexts(t => ({ ...t, [step]: '' }));
    setErr('');

    // Use the first selected model
    const modelId = selectedModelIds[0];
    if (!modelId) { setErr('No model selected.'); setGeneratingStep(null); return; }

    // Generate a unique session_id for this artifact generation run
    const genSessionId = `pipeline-${session.id}-step${step}-${Date.now()}`;
    const accumulated = { text: '' };

    // Set up stream listeners
    let unlistenChunk: UnlistenFn | null = null;
    let unlistenDone: UnlistenFn | null = null;
    let unlistenErr: UnlistenFn | null = null;

    const cleanup = () => {
      unlistenChunk?.();
      unlistenDone?.();
      unlistenErr?.();
    };

    try {
      unlistenChunk = await listen<{ chunk: string }>(`stream:chunk:${genSessionId}:${modelId}`, e => {
        accumulated.text += e.payload.chunk ?? '';
        setStreamTexts(t => ({ ...t, [step]: accumulated.text }));
      });

      unlistenDone = await listen(`stream:done:${genSessionId}:${modelId}`, async () => {
        cleanup();
        setGeneratingStep(null);
        if (!accumulated.text) return;
        try {
          const saved = await invoke<PipelineArtifact>('save_artifact', {
            sessionId: session.id,
            step,
            contentMd: accumulated.text,
            causedByMsg: null,
          });
          setArtifacts(prev => ({ ...prev, [step]: saved }));
          setStreamTexts(t => ({ ...t, [step]: '' }));
        } catch (e) { setErr(String(e)); }
      });

      unlistenErr = await listen<{ error: string }>(`stream:error:${genSessionId}:${modelId}`, e => {
        cleanup();
        setGeneratingStep(null);
        setErr(e.payload.error ?? 'Generation failed');
      });

      // Issue governance challenge then invoke execute_prompt.
      // execute_prompt validates the compliance block before spawning model tasks;
      // without it the call fails immediately with "No active challenge found".
      const pipelineChallenge = await invoke<{ nonce: string; antigravity_hash: string; expires_at: string }>(
        'issue_antigravity_challenge', { sessionId: genSessionId }
      );
      const pipelineCompliance = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
        acknowledged: true,
        nonce: pipelineChallenge.nonce,
        antigravity_hash: pipelineChallenge.antigravity_hash,
        session_id: genSessionId,
        timestamp: new Date().toISOString(),
      });

      await invoke('execute_prompt', {
        input: {
          prompt: promptData.user_prompt,
          model_ids: [modelId],
          session_id: genSessionId,
          compliance_block: pipelineCompliance,
          system_prompt_override: promptData.system_prompt,
          context_files: null,
          images: null,
          history: null,
          conversation_id: null,
        }
      });
    } catch (e) {
      cleanup();
      setGeneratingStep(null);
      setErr(String(e));
    }
  }, [session.id, selectedModelIds]);

  // Pane dragging
  const handleDrag = useCallback((sepIndex: 0 | 1, deltaX: number) => {
    if (!containerRef.current) return;
    const totalW = containerRef.current.clientWidth;
    const pct = (deltaX / totalW) * 100;
    setWidths(prev => {
      const next = [...prev] as [number, number, number];
      if (sepIndex === 0) {
        next[0] = Math.max(15, prev[0] + pct);
        next[1] = Math.max(15, prev[1] - pct);
      } else {
        next[1] = Math.max(15, prev[1] + pct);
        next[2] = Math.max(15, prev[2] - pct);
      }
      saveWidths(next);
      return next;
    });
  }, []);

  const reloadArtifacts = useCallback(() => {
    invoke<PipelineArtifact[]>('get_artifacts', { sessionId: session.id })
      .then(list => {
        const map: Record<number, PipelineArtifact> = {};
        for (const a of list) map[a.step] = a;
        setArtifacts(map);
      });
  }, [session.id]);

  async function handleSimulate() {
    setErr('');
    try {
      const r = await invoke<SimulationResult>('simulate_pipeline_handoff', { sessionId: session.id });
      setSimResult(r);
    } catch (e) { setErr(String(e)); }
  }

  /** Save all generated plan artifacts to a user-chosen folder and register them
   *  in the IDE Conductor Files list so the Conductor can read them privately. */
  async function handleSendAllToConductorFiles() {
    const generated = [2, 3].filter(s => artifacts[s]?.content_md);
    if (!generated.length) { setErr('No generated artifacts to send yet.'); return; }
    setErr('');
    try {
      const folder = await openDialog({
        directory: true,
        title: 'Choose folder to save Conductor Files',
      });
      if (!folder || Array.isArray(folder)) return;

      const results: Array<{ name: string; path: string }> = [];
      for (const step of generated) {
        const art = artifacts[step];
        const meta = STEP_META[step];
        const filePath = `${folder}/${meta.file}`.replace(/\\/g, '/');
        await invoke('save_text_file', { path: filePath, content: art.content_md });
        results.push({ name: meta.file, path: filePath });
      }

      // Register all files in IDE Conductor Files list
      const existing: Array<{ name: string; path: string }> = JSON.parse(
        localStorage.getItem('ide_conductor_files') ?? '[]',
      );
      for (const r of results) {
        if (!existing.some(f => f.path === r.path)) {
          existing.push(r);
        }
      }
      localStorage.setItem('ide_conductor_files', JSON.stringify(existing));

      setMsg(
        `✅ ${results.length} plan file${results.length !== 1 ? 's' : ''} added to IDE Conductor Files. ` +
        `Switch to the IDE tab to continue work with the Conductor.`,
      );
      setTimeout(() => setMsg(''), 10000);
    } catch (e) { setErr(String(e)); }
  }

  async function handleLockAndSend(profile: string) {
    setSending(true); setErr('');
    try {
      const r = await invoke<Record<string, unknown>>('lock_and_send_to_orchestrator', {
        sessionId: session.id,
        executionProfile: profile,
      });
      setSendResult(r);
      setMsg('Sent to orchestrator. Audit chain entry recorded.');
    } catch (e) { setErr(String(e)); }
    finally { setSending(false); }
  }

  const allGenerated = [2, 3].every(s => artifacts[s]);
  const title = session.title ?? `Plan — ${new Date(session.created_at).toLocaleString()}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#0d1117', color: '#e2e8f0' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', padding: '8px 14px', background: '#0f172a', borderBottom: '1px solid #1e293b', flexShrink: 0, gap: 12 }}>
        <button style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', fontSize: '1rem' }} onClick={onClose}>←</button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <span style={{ fontSize: '0.78rem', color: '#64748b' }}>Plan · </span>
          <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#e2e8f0' }}>{title}</span>
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          {/* Send all plan files to IDE Conductor Files — available once any artifact is generated */}
          {[2, 3].some(s => artifacts[s]?.content_md) && (
            <button
              className="exec-btn exec-btn--outline exec-btn--sm"
              onClick={handleSendAllToConductorFiles}
              title="Save all generated plan files and add them to the IDE Conductor Files list"
              style={{ color: '#fbbf24', borderColor: 'rgba(251,191,36,0.5)' }}
            >
              📋 → Conductor Files
            </button>
          )}
          {allGenerated && !sendResult && (
            <>
              <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={handleSimulate}>
                🔍 Simulate
              </button>
              <button className="exec-btn exec-btn--sm" onClick={() => handleLockAndSend('supervised')} disabled={sending}>
                {sending ? 'Sending…' : '🚀 Lock All & Send to Orchestrator'}
              </button>
            </>
          )}
          {sendResult && <span style={{ fontSize: '0.75rem', color: '#4ade80' }}>✅ Sent</span>}
        </div>
      </div>

      {/* Simulation result */}
      {simResult && (
        <div style={{ padding: '8px 14px', background: simResult.approved ? '#0f2e1a' : '#2d1a0e', borderBottom: '1px solid #1e293b', flexShrink: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 600, color: simResult.approved ? '#4ade80' : '#f97316' }}>
              {simResult.approved ? '✅ Simulation passed' : '⚠ Simulation issues'}
            </span>
            <button style={{ fontSize: '0.68rem', color: '#64748b', background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setSimResult(null)}>✕</button>
          </div>
          <p style={{ fontSize: '0.72rem', color: '#94a3b8', margin: '4px 0 0' }}>{simResult.notes}</p>
          {simResult.issues.map((issue, i) => (
            <p key={i} style={{ fontSize: '0.72rem', color: '#f87171', margin: '2px 0 0' }}>• {issue}</p>
          ))}
        </div>
      )}

      {(err || msg) && (
        <div style={{ padding: '6px 14px', flexShrink: 0 }}>
          {err && <p style={{ color: '#f87171', fontSize: '0.75rem', margin: 0 }}>{err}</p>}
          {msg && <p style={{ color: '#4ade80', fontSize: '0.75rem', margin: 0 }}>{msg}</p>}
        </div>
      )}

      {/* Three-pane layout */}
      <div ref={containerRef} style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        {/* Pane 1 — Roadmap (Step 2) */}
        <div style={{ width: `${widths[0]}%`, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <ArtifactPane
            step={2}
            sessionId={session.id}
            artifact={artifacts[2] ?? null}
            generating={generatingStep === 2}
            streamText={streamTexts[2]}
            selectedModelIds={selectedModelIds}
            onGenerated={handleGenerateTrigger}
            onSendToChat={onSendToChat}
            onLocked={reloadArtifacts}
          />
        </div>

        <DragSep onDrag={dx => handleDrag(0, dx)} />

        {/* Pane 2 — Task List (Step 3) */}
        <div style={{ width: `${widths[1]}%`, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <ArtifactPane
            step={3}
            sessionId={session.id}
            artifact={artifacts[3] ?? null}
            generating={generatingStep === 3}
            streamText={streamTexts[3]}
            selectedModelIds={selectedModelIds}
            onGenerated={handleGenerateTrigger}
            onSendToChat={onSendToChat}
            onLocked={reloadArtifacts}
          />
        </div>

        <DragSep onDrag={dx => handleDrag(1, dx)} />

        {/* Pane 3 — Send to IDE Conductor Files */}
        <div style={{ width: `${widths[2]}%`, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <SendToIdePane
            roadmap={artifacts[2] ?? null}
            taskList={artifacts[3] ?? null}
          />
        </div>
      </div>
    </div>
  );
}
