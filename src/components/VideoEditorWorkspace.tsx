// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readTextFile } from '@tauri-apps/plugin-fs';

// ── Types ─────────────────────────────────────────────────────────────────────

interface RecordingInfo {
  recording_id: string;
  file_path: string;
  session_id: string | null;
  duration_s: number;
  size_bytes: number;
  created_at: string;
  edited: boolean;
  transcript: string | null;
  ai_analysis: string | null;
}

interface TextOverlay {
  id: string;
  text: string;
  start_s: number;
  end_s: number;
  position: 'top' | 'center' | 'bottom';
}

interface PluginSlot {
  slot_index: number;
  name: string;
  description?: string;
  version?: string;
  ffmpeg_args: string[];
  manifest_json?: string;
}

const EXPORT_PRESETS = [
  { id: 'youtube_hd',     label: 'YouTube HD',       res: '1920×1080', bitrate: '8 Mbps',  codec: 'H.264' },
  { id: 'youtube_4k',     label: 'YouTube 4K',        res: '3840×2160', bitrate: '35 Mbps', codec: 'H.264' },
  { id: 'tiktok',         label: 'TikTok / Shorts',   res: '1080×1920', bitrate: '6 Mbps',  codec: 'H.264' },
  { id: 'instagram_reel', label: 'Instagram Reel',    res: '1080×1920', bitrate: '6 Mbps',  codec: 'H.264' },
  { id: 'linkedin',       label: 'LinkedIn',          res: '1920×1080', bitrate: '5 Mbps',  codec: 'H.264' },
  { id: 'twitter_x',      label: 'Twitter / X',       res: '1280×720',  bitrate: '5 Mbps',  codec: 'H.264' },
  { id: 'custom',         label: 'Custom',            res: '—',         bitrate: '—',        codec: 'H.264' },
];

const ASPECT_PRESETS = [
  { id: '16:9',  label: '16:9',  w: 1920, h: 1080 },
  { id: '9:16',  label: '9:16',  w: 1080, h: 1920 },
  { id: '1:1',   label: '1:1',   w: 1080, h: 1080 },
  { id: '4:5',   label: '4:5',   w: 1080, h: 1350 },
  { id: 'custom', label: 'Custom', w: 0, h: 0 },
];

const TRANSITIONS = [
  { id: 'none',       label: 'Cut (no effect)' },
  { id: 'fade_black', label: 'Fade to/from Black' },
  { id: 'dissolve',   label: 'Cross Dissolve' },
  { id: 'slide_left', label: 'Slide Left' },
  { id: 'slide_right',label: 'Slide Right' },
  { id: 'zoom_in',    label: 'Zoom In' },
];

const PLUGIN_SLOT_COUNT = 6;

// ── Component ─────────────────────────────────────────────────────────────────

export const VideoEditorWorkspace: React.FC = () => {
  // Recordings
  const [recordings, setRecordings] = useState<RecordingInfo[]>([]);
  const [selected, setSelected] = useState<RecordingInfo | null>(null);

  // Playback
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // Trim (in seconds)
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState<number | null>(null);
  const trimDragging = useRef<'start' | 'end' | null>(null);
  const timelineRef = useRef<HTMLDivElement>(null);

  // Zoom
  const [zoom, setZoom] = useState(1);

  // Crop
  const [cropPreset, setCropPreset] = useState('16:9');
  const [cropBox, setCropBox] = useState({ x: 0, y: 0, w: 1920, h: 1080 });
  const [showCropOverlay, setShowCropOverlay] = useState(false);

  // Export preset
  const [exportPreset, setExportPreset] = useState('youtube_hd');
  const [customW, setCustomW] = useState(1920);
  const [customH, setCustomH] = useState(1080);
  const [customBitrate, setCustomBitrate] = useState(5000);

  // Transitions
  const [transitionType, setTransitionType] = useState('none');
  const [fadeInS, setFadeInS] = useState(0);
  const [fadeOutS, setFadeOutS] = useState(0);
  const [transitionDur, setTransitionDur] = useState(0.5);

  // Text overlays
  const [overlays, setOverlays] = useState<TextOverlay[]>([]);
  const [newText, setNewText] = useState('');
  const [newTextStart, setNewTextStart] = useState(0);
  const [newTextEnd, setNewTextEnd] = useState(3);
  const [newTextPos, setNewTextPos] = useState<'top' | 'center' | 'bottom'>('bottom');

  // AI Polish
  const [applyLoudnorm, setApplyLoudnorm] = useState(false);
  const [applyColorCorrection, setApplyColorCorrection] = useState(false);

  // Plugins
  const [plugins, setPlugins] = useState<PluginSlot[]>([]);

  // Music
  const [showMusicPanel, setShowMusicPanel] = useState(false);
  const [musicMood, setMusicMood] = useState('Cinematic');
  const [musicTempo, setMusicTempo] = useState(120);
  const [autoMatchDur, setAutoMatchDur] = useState(true);
  const [activeMusicTrack, setActiveMusicTrack] = useState<string | null>(null);

  // Export progress
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [ffmpegStatus, setFfmpegStatus] = useState<string | null>(null); // null = ready

  // Right panel tab
  const [activeTab, setActiveTab] = useState<'export' | 'trim' | 'crop' | 'transitions' | 'text' | 'plugins'>('export');

  // ── Load ───────────────────────────────────────────────────────────────────

  useEffect(() => {
    loadRecordings();
    loadPlugins();
    // Check/download FFmpeg on mount — runs once, silently if already present
    let unlisten: (() => void) | null = null;
    listen<{ msg: string }>('editor:ffmpeg_status', e => {
      const msg = e.payload.msg;
      setFfmpegStatus(msg.includes('ready') ? null : msg);
    }).then(fn => { unlisten = fn; });
    invoke<string>('ensure_ffmpeg_available')
      .then(() => setFfmpegStatus(null))
      .catch(e => setFfmpegStatus(`FFmpeg unavailable: ${e}`));
    return () => { unlisten?.(); };
  }, []);

  useEffect(() => {
    if (selected) {
      setTrimStart(0);
      setTrimEnd(selected.duration_s);
      setCropBox({ x: 0, y: 0, w: 1920, h: 1080 });
    }
  }, [selected?.recording_id]);

  const loadRecordings = async () => {
    try { setRecordings(await invoke<RecordingInfo[]>('list_recordings')); }
    catch {}
  };

  const loadPlugins = async () => {
    try { setPlugins(await invoke<PluginSlot[]>('list_video_plugins')); }
    catch {}
  };

  const handleImportVideo = async () => {
    try {
      const result = await open({
        title: 'Import Video',
        filters: [{ name: 'Video Files', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'wmv', 'm4v'] }],
        multiple: false,
      });
      const filePath = result as string | null;
      if (!filePath) return;
      setStatusMsg('Importing…');
      const rec = await invoke<RecordingInfo>('import_video_file', { filePath });
      setRecordings(prev => [rec, ...prev]);
      setSelected(rec);
      setIsPlaying(false);
      setStatusMsg('');
    } catch (e: any) {
      setStatusMsg(`Import failed: ${e}`);
    }
  };

  const handleRemoveRecording = async (recordingId: string, e: React.MouseEvent) => {
    e.stopPropagation(); // don't select the recording when clicking remove
    try {
      await invoke('remove_recording', { recordingId });
      setRecordings(prev => prev.filter(r => r.recording_id !== recordingId));
      if (selected?.recording_id === recordingId) {
        setSelected(null);
        setIsPlaying(false);
      }
    } catch (e: any) {
      setStatusMsg(`Remove failed: ${e}`);
    }
  };

  // ── Playback ───────────────────────────────────────────────────────────────

  const togglePlay = () => {
    if (!videoRef.current) return;
    if (isPlaying) videoRef.current.pause();
    else videoRef.current.play();
    setIsPlaying(!isPlaying);
  };

  const handleTimeUpdate = () => {
    if (videoRef.current) setPlayhead(videoRef.current.currentTime);
  };

  // ── Ruler scrubbing (12-D-1) ───────────────────────────────────────────────

  const handleRulerClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!selected || !timelineRef.current || !videoRef.current) return;
    const rect = timelineRef.current.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const t = ratio * selected.duration_s;
    videoRef.current.currentTime = Math.max(0, Math.min(t, selected.duration_s));
    setPlayhead(t);
  }, [selected]);

  // ── Trim drag handles ──────────────────────────────────────────────────────

  const startTrimDrag = (handle: 'start' | 'end') =>
    (e: React.MouseEvent) => { e.preventDefault(); trimDragging.current = handle; };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!trimDragging.current || !selected || !timelineRef.current) return;
      const rect = timelineRef.current.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const t = ratio * selected.duration_s;
      if (trimDragging.current === 'start') {
        setTrimStart(Math.min(t, (trimEnd ?? selected.duration_s) - 0.5));
      } else {
        setTrimEnd(Math.max(t, trimStart + 0.5));
      }
    };
    const onUp = () => { trimDragging.current = null; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, [selected, trimStart, trimEnd]);

  // ── Crop preset → cropBox ──────────────────────────────────────────────────

  useEffect(() => {
    const src_w = 1920, src_h = 1080;
    if (cropPreset === '16:9') {
      setCropBox({ x: 0, y: 0, w: src_w, h: src_h });
    } else if (cropPreset === '9:16') {
      const w = Math.round(src_h * 9 / 16);
      setCropBox({ x: Math.round((src_w - w) / 2), y: 0, w, h: src_h });
    } else if (cropPreset === '1:1') {
      const s = src_h;
      setCropBox({ x: Math.round((src_w - s) / 2), y: 0, w: s, h: s });
    } else if (cropPreset === '4:5') {
      const w = Math.round(src_h * 4 / 5);
      setCropBox({ x: Math.round((src_w - w) / 2), y: 0, w, h: src_h });
    }
  }, [cropPreset]);

  // ── Actions ────────────────────────────────────────────────────────────────

  const handleTranscribe = async () => {
    if (!selected) return;
    setStatusMsg('Transcribing…');
    try { await invoke('transcribe_recording', { recordingId: selected.recording_id }); await loadRecordings(); }
    catch (e: any) { setStatusMsg(String(e)); }
    finally { setStatusMsg(''); }
  };

  const handleAIPolish = async () => {
    if (!selected) return;
    setStatusMsg('Running AI Polish…');
    setExportProgress(0);
    const unlisten = await listen<{ percent: number }>('editor:progress', e => setExportProgress(e.payload.percent));
    try {
      await invoke('analyze_recording', { recordingId: selected.recording_id });
      await loadRecordings();
      setStatusMsg('AI Polish complete!');
    } catch (e: any) { setStatusMsg(String(e)); }
    finally { unlisten(); setExportProgress(null); }
  };

  const buildEdits = () => {
    const effectiveTrimEnd = trimEnd ?? (selected?.duration_s ?? 0);
    const edits: Record<string, unknown> = {
      export_preset: exportPreset,
      trim_start_s: trimStart > 0 ? trimStart : undefined,
      trim_end_s: effectiveTrimEnd < (selected?.duration_s ?? 0) ? effectiveTrimEnd : undefined,
      apply_loudnorm: applyLoudnorm,
      apply_color_correction: applyColorCorrection,
      text_overlays: overlays.map(o => ({
        text: o.text, start_s: o.start_s, end_s: o.end_s, position: o.position,
      })),
      plugin_vf_filters: plugins
        .filter(p => p.ffmpeg_args.length > 0)
        .flatMap(p => p.ffmpeg_args),
    };

    if (exportPreset === 'custom') {
      edits.width = customW;
      edits.height = customH;
      edits.bitrate_kbps = customBitrate;
    }

    // Crop — only send if not full 16:9 frame
    if (cropPreset !== '16:9' || cropBox.x !== 0 || cropBox.y !== 0) {
      edits.crop = cropBox;
    }

    // Transitions
    if (transitionType !== 'none') {
      if (transitionType === 'fade_black') {
        edits.fade_in_s  = transitionDur;
        edits.fade_out_s = transitionDur;
      } else {
        edits.fade_in_s  = transitionDur;
        edits.fade_out_s = transitionDur;
      }
    } else {
      if (fadeInS > 0)  edits.fade_in_s  = fadeInS;
      if (fadeOutS > 0) edits.fade_out_s = fadeOutS;
    }

    return edits;
  };

  const pickSavePath = async (defaultName: string): Promise<string | null> => {
    const result = await save({
      title: 'Save Video As',
      defaultPath: defaultName,
      filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
    });
    return result as string | null;
  };

  const handleExport = async () => {
    if (!selected || exportProgress !== null) return;
    const stem = selected.file_path.split(/[/\\]/).pop()?.replace(/\.[^.]+$/, '') ?? 'export';
    const savePath = await pickSavePath(`${stem}_export.mp4`);
    if (!savePath) return; // user cancelled
    setExportProgress(0);
    setStatusMsg('Exporting…');
    const unlisten = await listen<{ percent: number }>('editor:progress', e => setExportProgress(e.payload.percent));
    try {
      const path = await invoke<string>('apply_video_edits', {
        recordingId: selected.recording_id,
        edits: buildEdits(),
        savePath,
      });
      setStatusMsg(`Saved to ${path}`);
      await loadRecordings();
    } catch (e: any) { setStatusMsg(String(e)); }
    finally { unlisten(); setExportProgress(null); }
  };

  const handleCreateShort = async () => {
    if (!selected || exportProgress !== null) return;
    const stem = selected.file_path.split(/[/\\]/).pop()?.replace(/\.[^.]+$/, '') ?? 'short';
    const savePath = await pickSavePath(`${stem}_short.mp4`);
    if (!savePath) return; // user cancelled
    setExportProgress(0);
    setStatusMsg('Creating Short…');
    const unlisten = await listen<{ percent: number }>('editor:progress', e => setExportProgress(e.payload.percent));
    try {
      const path = await invoke<string>('export_highlight_clip', {
        recordingId: selected.recording_id,
        startMs: Math.round(trimStart * 1000),
        endMs: Math.round((trimEnd ?? selected.duration_s) * 1000),
        verticalCrop: true,
        savePath,
      });
      setStatusMsg(`Short saved to ${path}`);
    } catch (e: any) { setStatusMsg(String(e)); }
    finally { unlisten(); setExportProgress(null); }
  };

  const handleGenerateMusic = async () => {
    if (!selected) return;
    try {
      const dur = autoMatchDur ? selected.duration_s : undefined;
      const p = await invoke<string>('generate_instrumental_track', { mood: musicMood, tempo: musicTempo, durationS: dur });
      setActiveMusicTrack(p);
      setShowMusicPanel(false);
    } catch (e: any) { setStatusMsg(String(e)); }
  };

  // ── Plugin management (12-F-2, 12-F-4, 12-F-5) ───────────────────────────

  const handleAssignPlugin = async (slot: number) => {
    try {
      const path = await open({ filters: [{ name: 'Plugin Manifest', extensions: ['json'] }] }) as string | null;
      if (!path) return;
      const raw = await readTextFile(path);
      await invoke('assign_video_plugin', { slotIndex: slot, manifestJson: raw });
      await loadPlugins();
    } catch (e: any) { setStatusMsg(String(e)); }
  };

  const handleRemovePlugin = async (slot: number) => {
    try {
      await invoke('remove_video_plugin', { slotIndex: slot });
      await loadPlugins();
    } catch (e: any) { setStatusMsg(String(e)); }
  };

  const handleAddOverlay = () => {
    if (!newText.trim()) return;
    setOverlays(prev => [...prev, {
      id: Math.random().toString(36).slice(2),
      text: newText,
      start_s: newTextStart,
      end_s: newTextEnd,
      position: newTextPos,
    }]);
    setNewText('');
  };

  // ── Timeline helpers ───────────────────────────────────────────────────────

  const dur = selected?.duration_s ?? 1;
  const startPct = (trimStart / dur) * 100;
  const endPct   = ((trimEnd ?? dur) / dur) * 100;
  const playPct  = (playhead / dur) * 100;

  const trackWidth = `${100 * zoom}%`;

  // ── Render ─────────────────────────────────────────────────────────────────

  const panelStyle: React.CSSProperties = {
    width: 230,
    minWidth: 230,
    borderLeft: '1px solid var(--color-border)',
    background: 'var(--color-bg-surface)',
    display: 'flex',
    flexDirection: 'column',
    overflowY: 'auto',
  };

  const tabStyle = (id: string): React.CSSProperties => ({
    flex: 1,
    padding: '5px 2px',
    fontSize: 10,
    background: activeTab === id ? 'var(--color-accent)' : 'transparent',
    color: activeTab === id ? '#fff' : 'var(--color-text-secondary)',
    border: 'none',
    cursor: 'pointer',
    borderBottom: activeTab === id ? 'none' : '1px solid var(--color-border)',
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--color-bg-primary)', color: 'var(--color-text-primary)' }}>

      {/* Header */}
      <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 16 }}>Session Editor</h2>
          {ffmpegStatus && (
            <div style={{ fontSize: 11, color: ffmpegStatus.includes('unavailable') ? '#ef4444' : 'var(--color-accent)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
              {!ffmpegStatus.includes('unavailable') && (
                <span className="bj2-auto-spinner" style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', border: '2px solid var(--color-accent)', borderTopColor: 'transparent' }} />
              )}
              {ffmpegStatus}
            </div>
          )}
          {!ffmpegStatus && statusMsg && <div style={{ fontSize: 11, color: exportProgress !== null ? 'var(--color-accent)' : 'var(--color-text-secondary)', marginTop: 2 }}>{statusMsg}</div>}
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {exportProgress !== null && (
            <div style={{ width: 80, height: 6, background: 'var(--color-bg-elevated)', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${exportProgress}%`, background: 'var(--color-accent)', transition: 'width .3s' }} />
            </div>
          )}
          <button className="btn-secondary" onClick={handleTranscribe} disabled={!selected || !!selected.transcript}
            title="Auto-Caption — transcribe speech to timed captions using local Whisper; captions appear on the Text track">
            Auto-Caption
          </button>
          <button className="btn-secondary" onClick={handleAIPolish} disabled={!selected || exportProgress !== null}
            title="AI Polish — normalize audio levels and apply subtle color correction to the entire video">
            AI Polish
          </button>
          <button className="btn-secondary" onClick={handleCreateShort} disabled={!selected || exportProgress !== null}
            title="Create a Short — export a vertical 9:16 clip for TikTok or YouTube Shorts">
            Create Short
          </button>
          {/* IMG-2-6: Open current frame in Picture Editor */}
          <button className="btn-secondary"
            disabled={!selected || !videoRef.current}
            title="Open current frame in Picture Editor — exports the current video frame as PNG"
            onClick={() => {
              if (!videoRef.current) return;
              const cvs = document.createElement('canvas');
              cvs.width = videoRef.current.videoWidth || 1920;
              cvs.height = videoRef.current.videoHeight || 1080;
              cvs.getContext('2d')!.drawImage(videoRef.current, 0, 0);
              const dataUrl = cvs.toDataURL('image/png');
              // Store in sessionStorage for Picture Editor to pick up
              sessionStorage.setItem('img_editor_from_video', dataUrl);
              window.dispatchEvent(new CustomEvent('coe:navigate', { detail: 'piceditor' }));
            }}>
            🖼 Frame → Picture
          </button>
          <button
            style={{ background: 'var(--color-accent)', color: '#fff', border: 'none', padding: '6px 14px', borderRadius: 4, cursor: 'pointer', fontSize: 13, opacity: (!selected || exportProgress !== null) ? 0.5 : 1 }}
            onClick={handleExport}
            disabled={!selected || exportProgress !== null}
            title="Export Video — render and save the final video using the selected platform preset"
          >
            {exportProgress !== null ? `${Math.round(exportProgress)}%` : 'Export Video'}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>

        {/* Sidebar: recordings */}
        <div style={{ width: 220, borderRight: '1px solid var(--color-border)', background: 'var(--color-bg-surface)', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
          <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 600, fontSize: 13 }}>My Recordings</span>
            <button
              onClick={handleImportVideo}
              title="Import a video file from your computer"
              style={{ fontSize: 11, background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', padding: '3px 8px', borderRadius: 3, cursor: 'pointer' }}
            >+ Import</button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {recordings.length === 0 && (
              <div style={{ padding: 12, fontSize: 12, color: 'var(--color-text-secondary)' }}>No recordings yet.</div>
            )}
            {recordings.map(r => (
              <div
                key={r.recording_id}
                onClick={() => { setSelected(r); setIsPlaying(false); }}
                style={{ padding: '8px 12px', borderBottom: '1px solid var(--color-border)', cursor: 'pointer', background: selected?.recording_id === r.recording_id ? 'var(--color-bg-elevated)' : 'transparent', display: 'flex', alignItems: 'flex-start', gap: 4 }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {r.file_path.split(/[/\\]/).pop() ?? `${r.created_at.split('T')[0]} Session`}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginTop: 2 }}>
                    {r.duration_s}s · {(r.size_bytes / 1048576).toFixed(1)} MB
                    {r.edited && ' · ✏️'}{r.ai_analysis && ' · ✨'}
                  </div>
                </div>
                <button
                  onClick={e => handleRemoveRecording(r.recording_id, e)}
                  title="Remove from list (file is not deleted)"
                  style={{ flexShrink: 0, background: 'transparent', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: '0 2px', opacity: 0.6 }}
                  onMouseEnter={e => (e.currentTarget.style.opacity = '1')}
                  onMouseLeave={e => (e.currentTarget.style.opacity = '0.6')}
                >×</button>
              </div>
            ))}
          </div>
        </div>

        {/* Main editor */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          {selected ? (
            <>
              {/* Preview */}
              <div style={{ flex: 1, background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative', minHeight: 0 }}>
                <video
                  ref={videoRef}
                  src={convertFileSrc(selected.file_path)}
                  style={{ maxHeight: '100%', maxWidth: '100%' }}
                  onTimeUpdate={handleTimeUpdate}
                  onEnded={() => setIsPlaying(false)}
                />

                {/* Crop overlay (12-A-3) */}
                {showCropOverlay && (
                  <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
                      <div style={{
                        position: 'absolute',
                        left: `${(cropBox.x / 1920) * 100}%`,
                        top: `${(cropBox.y / 1080) * 100}%`,
                        width: `${(cropBox.w / 1920) * 100}%`,
                        height: `${(cropBox.h / 1080) * 100}%`,
                        border: '2px solid #3b82f6',
                        boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)',
                        zIndex: 10,
                      }} />
                    </div>
                  </div>
                )}

                <div style={{ position: 'absolute', bottom: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button onClick={togglePlay} style={{ padding: '6px 14px', background: 'rgba(0,0,0,0.7)', border: '1px solid #555', color: '#fff', borderRadius: 4, cursor: 'pointer', fontSize: 13 }}>
                    {isPlaying ? '⏸ Pause' : '▶ Play'}
                  </button>
                  <span style={{ color: '#ccc', fontSize: 12 }}>{playhead.toFixed(2)}s / {selected.duration_s}s</span>
                </div>
              </div>

              {/* Timeline (12-D-1, 12-D-2) */}
              <div style={{ height: 220, borderTop: '1px solid var(--color-border)', background: 'var(--color-bg-surface)', display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
                {/* Toolbar row */}
                <div style={{ padding: '4px 12px', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: 10, fontSize: 11 }}>
                  <span style={{ fontWeight: 600 }}>Timeline</span>
                  <span style={{ color: 'var(--color-text-secondary)' }}>{playhead.toFixed(2)}s</span>
                  <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ color: 'var(--color-text-secondary)' }}>Zoom</span>
                    <input type="range" min={1} max={8} step={0.5} value={zoom}
                      onChange={e => setZoom(Number(e.target.value))}
                      style={{ width: 70 }}
                      title="Zoom timeline — scroll to zoom in/out for precision editing"
                    />
                    <span style={{ color: 'var(--color-text-secondary)', width: 24 }}>{zoom}×</span>
                  </div>
                </div>

                {/* Ruler */}
                <div
                  ref={timelineRef}
                  onClick={handleRulerClick}
                  style={{ height: 20, background: 'var(--color-bg-elevated)', cursor: 'col-resize', position: 'relative', flexShrink: 0, overflow: 'hidden' }}
                >
                  {/* Ruler ticks */}
                  {Array.from({ length: Math.min(20, Math.ceil(dur * zoom)) }, (_, i) => {
                    const t = (i / (Math.min(20, Math.ceil(dur * zoom)) - 1)) * dur;
                    return (
                      <div key={i} style={{ position: 'absolute', left: `${(t / dur) * 100}%`, top: 4, fontSize: 9, color: 'var(--color-text-secondary)', transform: 'translateX(-50%)' }}>
                        {t.toFixed(0)}s
                      </div>
                    );
                  })}
                  {/* Playhead */}
                  <div style={{ position: 'absolute', left: `${playPct}%`, top: 0, bottom: 0, width: 2, background: '#ef4444', pointerEvents: 'none' }} />
                </div>

                {/* Tracks */}
                <div style={{ flex: 1, overflowX: 'auto', overflowY: 'hidden' }}>
                  <div style={{ width: trackWidth, minWidth: '100%', height: '100%', padding: '6px 0', display: 'flex', flexDirection: 'column', gap: 5 }}>

                    {/* Text track (12-D-3) */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px' }}>
                      <div style={{ width: 44, fontSize: 10, color: 'var(--color-text-secondary)', flexShrink: 0 }}>Text</div>
                      <div style={{ flex: 1, height: 24, background: 'var(--color-bg-input)', borderRadius: 3, position: 'relative' }}>
                        {overlays.map(o => (
                          <div key={o.id} style={{
                            position: 'absolute',
                            left: `${(o.start_s / dur) * 100}%`,
                            width: `${((o.end_s - o.start_s) / dur) * 100}%`,
                            height: '100%',
                            background: 'rgba(59,130,246,0.35)',
                            border: '1px solid #3b82f6',
                            borderRadius: 2,
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            fontSize: 9, color: '#90cdf4', overflow: 'hidden', whiteSpace: 'nowrap',
                          }}>
                            {o.text}
                          </div>
                        ))}
                        {selected.transcript && overlays.length === 0 && (
                          <div style={{ position: 'absolute', left: '5%', width: '90%', height: '100%', background: 'rgba(59,130,246,0.2)', border: '1px solid #3b82f6', borderRadius: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, color: '#90cdf4' }}>
                            Auto Captions
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Video track with trim handles (12-A-2) */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px' }}>
                      <div style={{ width: 44, fontSize: 10, color: 'var(--color-text-secondary)', flexShrink: 0 }}>Video</div>
                      <div style={{ flex: 1, height: 32, background: 'var(--color-bg-input)', borderRadius: 3, position: 'relative' }}>
                        {/* Darkened region before trimStart */}
                        <div style={{ position: 'absolute', left: 0, width: `${startPct}%`, height: '100%', background: 'rgba(0,0,0,0.55)', zIndex: 2, borderRadius: '3px 0 0 3px' }} />
                        {/* Active clip */}
                        <div style={{ position: 'absolute', left: `${startPct}%`, width: `${endPct - startPct}%`, height: '100%', background: 'var(--color-accent)', opacity: 0.85 }} />
                        {/* Darkened region after trimEnd */}
                        <div style={{ position: 'absolute', left: `${endPct}%`, right: 0, height: '100%', background: 'rgba(0,0,0,0.55)', zIndex: 2, borderRadius: '0 3px 3px 0' }} />
                        {/* Trim start handle */}
                        <div
                          onMouseDown={startTrimDrag('start')}
                          style={{ position: 'absolute', left: `${startPct}%`, top: 0, bottom: 0, width: 8, background: '#f59e0b', zIndex: 5, cursor: 'ew-resize', transform: 'translateX(-50%)', borderRadius: 2 }}
                          title="Drag to set trim start"
                        />
                        {/* Trim end handle */}
                        <div
                          onMouseDown={startTrimDrag('end')}
                          style={{ position: 'absolute', left: `${endPct}%`, top: 0, bottom: 0, width: 8, background: '#f59e0b', zIndex: 5, cursor: 'ew-resize', transform: 'translateX(-50%)', borderRadius: 2 }}
                          title="Drag to set trim end"
                        />
                        {/* Playhead */}
                        <div style={{ position: 'absolute', left: `${playPct}%`, top: 0, bottom: 0, width: 2, background: '#ef4444', zIndex: 6, pointerEvents: 'none' }} />
                      </div>
                    </div>

                    {/* Voice track */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px' }}>
                      <div style={{ width: 44, fontSize: 10, color: 'var(--color-text-secondary)', flexShrink: 0 }}>Voice</div>
                      <div style={{ flex: 1, height: 20, background: 'var(--color-bg-input)', borderRadius: 3, position: 'relative', overflow: 'hidden' }}>
                        <div style={{ position: 'absolute', left: `${startPct}%`, width: `${endPct - startPct}%`, height: '100%', background: 'var(--color-success)', opacity: 0.5 }} />
                      </div>
                    </div>

                    {/* Music track */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px' }}>
                      <div style={{ width: 44, fontSize: 10, color: 'var(--color-text-secondary)', flexShrink: 0 }}>Music</div>
                      <div style={{ flex: 1, height: 20, background: 'var(--color-bg-input)', borderRadius: 3, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {activeMusicTrack ? (
                          <div style={{ position: 'absolute', inset: 0, background: 'var(--color-warning)', opacity: 0.5, borderRadius: 3, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9 }}>
                            {activeMusicTrack.split(/[/\\]/).pop()}
                          </div>
                        ) : (
                          <button
                            onClick={() => setShowMusicPanel(!showMusicPanel)}
                            style={{ fontSize: 10, background: 'transparent', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', padding: '1px 6px', borderRadius: 3, cursor: 'pointer' }}
                            title="Generate Music — open Music Studio to create a background score for this video"
                          >
                            + Generate Music
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-secondary)', fontSize: 14 }}>
              Select a recording from the sidebar to start editing.
            </div>
          )}
        </div>

        {/* Right panel */}
        <div style={panelStyle}>
          {/* Tab bar */}
          <div style={{ display: 'flex', borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}>
            {(['export','trim','crop','transitions','text','plugins'] as const).map(t => (
              <button key={t} onClick={() => setActiveTab(t)} style={tabStyle(t)}>
                {t.charAt(0).toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: 12 }}>

            {/* Export presets (12-B-1) */}
            {activeTab === 'export' && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Export Preset</div>
                {EXPORT_PRESETS.map(p => (
                  <label key={p.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginBottom: 6, cursor: 'pointer' }}>
                    <input type="radio" name="preset" value={p.id} checked={exportPreset === p.id} onChange={() => setExportPreset(p.id)} style={{ marginTop: 2 }} />
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 500 }}>{p.label}</div>
                      <div style={{ fontSize: 10, color: 'var(--color-text-secondary)' }}>{p.res} · {p.bitrate} · {p.codec}</div>
                    </div>
                  </label>
                ))}
                {exportPreset === 'custom' && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11 }}>
                    <label>Width <input type="number" value={customW} onChange={e => setCustomW(+e.target.value)} style={{ width: 70, marginLeft: 4, background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }} /></label>
                    <label>Height <input type="number" value={customH} onChange={e => setCustomH(+e.target.value)} style={{ width: 70, marginLeft: 4, background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }} /></label>
                    <label>Bitrate (kbps) <input type="number" value={customBitrate} onChange={e => setCustomBitrate(+e.target.value)} style={{ width: 70, marginLeft: 4, background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }} /></label>
                  </div>
                )}
                <div style={{ marginTop: 12, fontSize: 12, fontWeight: 600, marginBottom: 6 }}>AI Polish</div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, marginBottom: 4 }}>
                  <input type="checkbox" checked={applyLoudnorm} onChange={e => setApplyLoudnorm(e.target.checked)} />
                  Normalize audio (loudnorm)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                  <input type="checkbox" checked={applyColorCorrection} onChange={e => setApplyColorCorrection(e.target.checked)} />
                  Color correction (contrast + saturation)
                </label>
              </div>
            )}

            {/* Trim (12-A-2) */}
            {activeTab === 'trim' && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Trim</div>
                <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginBottom: 10 }}>
                  Drag the yellow handles on the Video track, or enter values:
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 11 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    In point (s)
                    <input type="number" min={0} max={dur} step={0.1} value={trimStart.toFixed(2)}
                      onChange={e => setTrimStart(Math.min(+e.target.value, (trimEnd ?? dur) - 0.5))}
                      style={{ width: 70, marginLeft: 'auto', background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }}
                    />
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    Out point (s)
                    <input type="number" min={0} max={dur} step={0.1} value={(trimEnd ?? dur).toFixed(2)}
                      onChange={e => setTrimEnd(Math.max(+e.target.value, trimStart + 0.5))}
                      style={{ width: 70, marginLeft: 'auto', background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }}
                    />
                  </label>
                  <div style={{ color: 'var(--color-text-secondary)' }}>
                    Duration: {((trimEnd ?? dur) - trimStart).toFixed(2)}s
                  </div>
                  <button onClick={() => { setTrimStart(0); setTrimEnd(selected?.duration_s ?? null); }}
                    style={{ fontSize: 11, background: 'transparent', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', padding: '4px 8px', borderRadius: 3, cursor: 'pointer' }}>
                    Reset
                  </button>
                </div>
              </div>
            )}

            {/* Crop (12-A-3) */}
            {activeTab === 'crop' && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Crop / Resize</div>
                {ASPECT_PRESETS.map(p => (
                  <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, fontSize: 11, cursor: 'pointer' }}>
                    <input type="radio" name="crop" value={p.id} checked={cropPreset === p.id} onChange={() => setCropPreset(p.id)} />
                    {p.label}
                  </label>
                ))}
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, marginTop: 6 }}>
                  <input type="checkbox" checked={showCropOverlay} onChange={e => setShowCropOverlay(e.target.checked)} />
                  Show crop overlay on preview
                </label>
                {cropPreset === 'custom' && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11 }}>
                    {(['x','y','w','h'] as const).map(k => (
                      <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        {k.toUpperCase()}
                        <input type="number" value={cropBox[k]} onChange={e => setCropBox(prev => ({ ...prev, [k]: +e.target.value }))}
                          style={{ width: 70, marginLeft: 'auto', background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }}
                        />
                      </label>
                    ))}
                  </div>
                )}
                <button
                  onClick={handleCreateShort}
                  disabled={!selected || exportProgress !== null}
                  style={{ marginTop: 12, width: '100%', padding: '6px', background: 'var(--color-accent)', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}
                >
                  Create a Short (9:16)
                </button>
              </div>
            )}

            {/* Transitions (12-C-1, 12-C-2) */}
            {activeTab === 'transitions' && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Transitions</div>
                {TRANSITIONS.map(t => (
                  <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5, fontSize: 11, cursor: 'pointer' }}>
                    <input type="radio" name="trans" value={t.id} checked={transitionType === t.id} onChange={() => setTransitionType(t.id)} />
                    {t.label}
                  </label>
                ))}
                {transitionType !== 'none' && (
                  <div style={{ marginTop: 8 }}>
                    <label style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
                      Duration
                      <select value={transitionDur} onChange={e => setTransitionDur(+e.target.value)}
                        style={{ marginLeft: 'auto', background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px', fontSize: 11 }}>
                        <option value={0.3}>0.3s</option>
                        <option value={0.5}>0.5s</option>
                        <option value={1}>1s</option>
                        <option value={2}>2s</option>
                      </select>
                    </label>
                  </div>
                )}
                <div style={{ marginTop: 14, fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Manual Fade</div>
                <label style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  Fade in (s)
                  <input type="number" min={0} max={5} step={0.1} value={fadeInS}
                    onChange={e => setFadeInS(+e.target.value)}
                    style={{ width: 55, marginLeft: 'auto', background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }}
                  />
                </label>
                <label style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
                  Fade out (s)
                  <input type="number" min={0} max={5} step={0.1} value={fadeOutS}
                    onChange={e => setFadeOutS(+e.target.value)}
                    style={{ width: 55, marginLeft: 'auto', background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }}
                  />
                </label>

                {/* Plugin-compatible transition import (12-C-3) */}
                <div style={{ marginTop: 14, fontSize: 11, color: 'var(--color-text-secondary)', borderTop: '1px solid var(--color-border)', paddingTop: 10 }}>
                  Drop a <code>.json</code> preset file into the Plugins tab to add custom transitions. Format: <code>{"{ name, ffmpeg_filter }"}</code>
                </div>
              </div>
            )}

            {/* Text overlays (12-D-3) */}
            {activeTab === 'text' && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Title Cards</div>
                {overlays.map(o => (
                  <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4, fontSize: 11, background: 'var(--color-bg-elevated)', padding: '4px 6px', borderRadius: 3 }}>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.text}</span>
                    <span style={{ color: 'var(--color-text-secondary)', whiteSpace: 'nowrap' }}>{o.start_s}–{o.end_s}s</span>
                    <button onClick={() => setOverlays(prev => prev.filter(x => x.id !== o.id))}
                      style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: 14, lineHeight: 1 }}>×</button>
                  </div>
                ))}
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11 }}>
                  <input value={newText} onChange={e => setNewText(e.target.value)} placeholder="Title text…"
                    style={{ width: '100%', background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '4px 6px', fontSize: 11 }}
                  />
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <label>Start<input type="number" min={0} step={0.5} value={newTextStart} onChange={e => setNewTextStart(+e.target.value)} style={{ width: 50, marginLeft: 4, background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }} /></label>
                    <label>End<input type="number" min={0} step={0.5} value={newTextEnd} onChange={e => setNewTextEnd(+e.target.value)} style={{ width: 50, marginLeft: 4, background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px' }} /></label>
                  </div>
                  <select value={newTextPos} onChange={e => setNewTextPos(e.target.value as typeof newTextPos)}
                    style={{ background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, padding: '2px 4px', fontSize: 11 }}>
                    <option value="top">Top</option>
                    <option value="center">Center</option>
                    <option value="bottom">Bottom</option>
                  </select>
                  <button onClick={handleAddOverlay} disabled={!newText.trim()}
                    style={{ padding: '5px', background: 'var(--color-accent)', color: '#fff', border: 'none', borderRadius: 3, cursor: 'pointer', fontSize: 11 }}>
                    + Add Title Card
                  </button>
                </div>
              </div>
            )}

            {/* Plugin slots (12-F-2, 12-F-3, 12-F-4, 12-F-5) */}
            {activeTab === 'plugins' && (
              <div>
                <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Plugins</div>
                  <button
                    title="What is a plugin? A plugin is a .json manifest that adds FFmpeg processing to your export. Build one with the IDE Agent: { name, description, version, vf_filters: ['eq=contrast=1.1'] }"
                    onClick={() => alert('Plugin API Contract\n\nA plugin is a .json file:\n{\n  "name": "My Filter",\n  "description": "Adds contrast",\n  "version": "1.0.0",\n  "vf_filters": ["eq=contrast=1.1:saturation=1.05"]\n}\n\nCreate one with IDE → Agent → "Write a video plugin that adds warm tones"\nSee PLUGIN_CONTRACT.md in the repo for the full spec.')}
                    style={{ marginLeft: 6, background: 'transparent', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 14, lineHeight: 1 }}
                  >ℹ️</button>
                </div>
                <div style={{ fontSize: 10, color: 'var(--color-text-secondary)', marginBottom: 10 }}>
                  Plugins inject FFmpeg filters into the render pipeline in slot order.
                </div>
                {Array.from({ length: PLUGIN_SLOT_COUNT }, (_, i) => {
                  const slot = plugins.find(p => p.slot_index === i);
                  return (
                    <div key={i} style={{ border: '1px solid var(--color-border)', borderRadius: 4, padding: '8px', marginBottom: 6, background: slot ? 'var(--color-bg-elevated)' : 'transparent' }}>
                      {slot ? (
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <span style={{ fontSize: 12, fontWeight: 500 }}>{slot.name}</span>
                            <button onClick={() => handleRemovePlugin(i)}
                              style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: 13 }}>×</button>
                          </div>
                          {slot.description && <div style={{ fontSize: 10, color: 'var(--color-text-secondary)', marginTop: 2 }}>{slot.description}</div>}
                          {slot.version && <div style={{ fontSize: 10, color: 'var(--color-text-secondary)' }}>v{slot.version}</div>}
                          <div style={{ fontSize: 10, color: '#10b981', marginTop: 2 }}>{slot.ffmpeg_args.length} filter{slot.ffmpeg_args.length !== 1 ? 's' : ''}</div>
                        </div>
                      ) : (
                        <button onClick={() => handleAssignPlugin(i)}
                          style={{ width: '100%', padding: '6px', background: 'transparent', border: '1px dashed var(--color-border)', color: 'var(--color-text-secondary)', borderRadius: 3, cursor: 'pointer', fontSize: 11 }}>
                          + Slot {i + 1} — Assign plugin…
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Music generator popup */}
      {showMusicPanel && (
        <div style={{ position: 'fixed', bottom: 80, right: 250, background: 'var(--color-bg-surface)', border: '1px solid var(--color-border)', borderRadius: 6, padding: 14, width: 220, zIndex: 100, boxShadow: '0 4px 16px rgba(0,0,0,0.5)' }}>
          <h4 style={{ margin: '0 0 8px 0', fontSize: 12 }}>AI Instrumental Generator</h4>
          <select value={musicMood} onChange={e => setMusicMood(e.target.value)} style={{ width: '100%', marginBottom: 8, padding: 4, background: 'var(--color-bg-input)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 3, fontSize: 11 }}>
            {['Ambient','Lo-fi','Upbeat','Cinematic','Focus'].map(m => <option key={m}>{m}</option>)}
          </select>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, fontSize: 11 }}>
            <span>Tempo ({musicTempo} BPM)</span>
            <input type="range" min={60} max={180} value={musicTempo} onChange={e => setMusicTempo(+e.target.value)} style={{ width: 80 }} />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, marginBottom: 10 }}>
            <input type="checkbox" checked={autoMatchDur} onChange={e => setAutoMatchDur(e.target.checked)} />
            Auto-match video duration
          </label>
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            <button onClick={() => setShowMusicPanel(false)} style={{ background: 'transparent', border: '1px solid var(--color-border)', color: 'inherit', padding: '4px 8px', borderRadius: 3, fontSize: 11, cursor: 'pointer' }}>Cancel</button>
            <button onClick={handleGenerateMusic} style={{ background: 'var(--color-accent)', border: 'none', color: '#fff', padding: '4px 8px', borderRadius: 3, fontSize: 11, cursor: 'pointer' }}>Generate</button>
          </div>
        </div>
      )}
    </div>
  );
};
