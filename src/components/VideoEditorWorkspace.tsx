// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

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

export const VideoEditorWorkspace: React.FC = () => {
  const [recordings, setRecordings] = useState<RecordingInfo[]>([]);
  const [selectedRecording, setSelectedRecording] = useState<RecordingInfo | null>(null);
  
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // Music Generator State
  const [showMusicGenerator, setShowMusicGenerator] = useState(false);
  const [musicMood, setMusicMood] = useState('Cinematic');
  const [musicTempo, setMusicTempo] = useState(120);
  const [autoMatchDuration, setAutoMatchDuration] = useState(true);
  const [generatedTracks, setGeneratedTracks] = useState<string[]>([]);
  const [activeMusicTrack, setActiveMusicTrack] = useState<string | null>(null);

  // Editor progress
  const [exportProgress, setExportProgress] = useState<number | null>(null);

  useEffect(() => {
    loadRecordings();
  }, []);

  const loadRecordings = async () => {
    try {
      const recs = await invoke<RecordingInfo[]>('list_recordings');
      setRecordings(recs);
    } catch (e) {
      console.error(e);
    }
  };

  const handleTranscribe = async () => {
    if (!selectedRecording) return;
    try {
      await invoke('transcribe_recording', { recordingId: selectedRecording.recording_id });
      await loadRecordings();
    } catch (e) {
      console.error(e);
    }
  };

  const handleAnalyze = async () => {
    if (!selectedRecording) return;
    try {
      await invoke('analyze_recording', { recordingId: selectedRecording.recording_id });
      await loadRecordings();
    } catch (e) {
      console.error(e);
    }
  };

  const togglePlay = () => {
    if (!videoRef.current) return;
    if (isPlaying) {
      videoRef.current.pause();
    } else {
      videoRef.current.play();
    }
    setIsPlaying(!isPlaying);
  };

  const handleTimeUpdate = () => {
    if (videoRef.current) {
      setPlayhead(videoRef.current.currentTime);
    }
  };

  const handleGenerateMusic = async () => {
    if (!selectedRecording) return;
    try {
      const duration = autoMatchDuration ? selectedRecording.duration_s : undefined;
      const trackPath = await invoke<string>('generate_instrumental_track', { mood: musicMood, tempo: musicTempo, durationS: duration });
      setGeneratedTracks([...generatedTracks, trackPath]);
      setActiveMusicTrack(trackPath);
      setShowMusicGenerator(false);
    } catch (e) {
      console.error(e);
    }
  };

  const handleExportVideo = async () => {
    if (!selectedRecording) return;
    try {
      setExportProgress(0);
      const unlisten = await listen<any>('editor:progress', (e) => {
        setExportProgress(e.payload.percent);
      });
      const path = await invoke<string>('apply_video_edits', { recordingId: selectedRecording.recording_id, edits: {} });
      unlisten();
      setExportProgress(null);
      alert(`Exported to ${path}`);
    } catch (e) {
      console.error(e);
      setExportProgress(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--color-bg-primary)', color: 'var(--color-text-primary)' }}>
      {/* Header */}
      <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '18px' }}>Session Editor</h2>
          <p style={{ margin: 0, fontSize: '12px', color: 'var(--color-text-secondary)' }}>Record, polish, and publish sessions.</p>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button 
            className="btn-secondary"
            onClick={handleTranscribe}
            disabled={!selectedRecording || !!selectedRecording.transcript}
          >
            Auto-Caption (Whisper)
          </button>
          <button 
            className="btn-secondary"
            onClick={handleAnalyze}
            disabled={!selectedRecording || !selectedRecording.transcript || !!selectedRecording.ai_analysis}
          >
            AI Polish
          </button>
          <button 
            className="btn-download"
            onClick={handleExportVideo}
            style={{ background: 'var(--color-accent)', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '4px', cursor: 'pointer' }}
            disabled={!selectedRecording || exportProgress !== null}
          >
            {exportProgress !== null ? `Exporting... ${exportProgress}%` : 'Export Video'}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        {/* Sidebar: Recordings List */}
        <div style={{ width: '250px', borderRight: '1px solid var(--color-border)', background: 'var(--color-bg-surface)', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '12px', fontWeight: 'bold', fontSize: '14px', borderBottom: '1px solid var(--color-border)' }}>My Recordings</div>
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {recordings.map(r => (
              <div 
                key={r.recording_id}
                onClick={() => setSelectedRecording(r)}
                style={{ 
                  padding: '12px', 
                  borderBottom: '1px solid var(--color-border)', 
                  cursor: 'pointer',
                  background: selectedRecording?.recording_id === r.recording_id ? 'var(--color-bg-elevated)' : 'transparent'
                }}
              >
                <div style={{ fontSize: '13px', fontWeight: 'bold' }}>{r.created_at.split('T')[0]} Session</div>
                <div style={{ fontSize: '11px', color: 'var(--color-text-secondary)', marginTop: '4px' }}>
                  Duration: {r.duration_s}s | {(r.size_bytes / 1024 / 1024).toFixed(1)} MB
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Main Editor Area */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          {selectedRecording ? (
            <>
              {/* Preview Player */}
              <div style={{ flex: 1, background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative' }}>
                <video 
                  ref={videoRef}
                  src={`asset://localhost/${selectedRecording.file_path}`} 
                  style={{ maxHeight: '100%', maxWidth: '100%' }}
                  onTimeUpdate={handleTimeUpdate}
                />
                <div style={{ position: 'absolute', bottom: '16px', display: 'flex', gap: '8px' }}>
                  <button onClick={togglePlay} style={{ padding: '8px 16px', background: 'var(--color-bg-surface)', border: '1px solid var(--color-border)', color: '#fff', borderRadius: '4px', cursor: 'pointer' }}>
                    {isPlaying ? 'Pause' : 'Play'}
                  </button>
                </div>
              </div>

              {/* Timeline */}
              <div style={{ height: '300px', borderTop: '1px solid var(--color-border)', background: 'var(--color-bg-surface)', display: 'flex', flexDirection: 'column' }}>
                <div style={{ padding: '8px', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center' }}>
                  <div style={{ fontSize: '12px', fontWeight: 'bold' }}>Timeline</div>
                  <div style={{ flex: 1, height: '1px', background: 'var(--color-border)', margin: '0 16px' }} />
                  <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)' }}>{playhead.toFixed(2)}s</div>
                </div>

                <div style={{ flex: 1, padding: '16px', display: 'flex', flexDirection: 'column', gap: '8px', overflowY: 'auto' }}>
                  {/* Text Track */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '60px', fontSize: '11px', color: 'var(--color-text-secondary)' }}>Text</div>
                    <div style={{ flex: 1, height: '30px', background: 'var(--color-bg-input)', borderRadius: '4px', position: 'relative' }}>
                      {/* Subtitles mock */}
                      {selectedRecording.transcript && (
                        <div style={{ position: 'absolute', left: '10%', width: '40%', height: '100%', background: 'rgba(59, 130, 246, 0.2)', border: '1px solid #3b82f6', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '10px' }}>
                          Auto Captions
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Video Track */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '60px', fontSize: '11px', color: 'var(--color-text-secondary)' }}>Video</div>
                    <div style={{ flex: 1, height: '40px', background: 'var(--color-bg-input)', borderRadius: '4px', position: 'relative', overflow: 'hidden' }}>
                      <div style={{ position: 'absolute', left: 0, right: 0, height: '100%', background: 'var(--color-accent)' }}>
                        {selectedRecording.ai_analysis && (
                          <div style={{ position: 'absolute', left: '20%', width: '10%', height: '100%', background: 'rgba(0,0,0,0.5)', border: '1px dashed red' }} title="Suggested Cut" />
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Voice Track */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '60px', fontSize: '11px', color: 'var(--color-text-secondary)' }}>Voice</div>
                    <div style={{ flex: 1, height: '30px', background: 'var(--color-bg-input)', borderRadius: '4px', position: 'relative', overflow: 'hidden' }}>
                      <div style={{ position: 'absolute', left: 0, right: 0, height: '100%', background: 'var(--color-success)', opacity: 0.5 }} />
                    </div>
                  </div>

                  {/* Music Track */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '60px', fontSize: '11px', color: 'var(--color-text-secondary)' }}>Music</div>
                    <div style={{ flex: 1, height: '30px', background: 'var(--color-bg-input)', borderRadius: '4px', position: 'relative', overflow: 'visible', display: 'flex', alignItems: 'center' }}>
                      {activeMusicTrack ? (
                        <div style={{ position: 'absolute', left: '0%', width: '100%', height: '100%', background: 'var(--color-warning)', opacity: 0.5, border: '1px solid orange', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: 'bold' }}>
                          {activeMusicTrack}
                        </div>
                      ) : (
                        <button 
                          onClick={() => setShowMusicGenerator(!showMusicGenerator)}
                          style={{ margin: '0 auto', fontSize: '11px', background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', padding: '2px 8px', borderRadius: '4px', cursor: 'pointer', zIndex: 10 }}
                        >
                          Generate Music
                        </button>
                      )}
                      
                      {showMusicGenerator && (
                        <div style={{ position: 'absolute', top: '-130px', left: '50%', transform: 'translateX(-50%)', background: 'var(--color-bg-surface)', border: '1px solid var(--color-border)', borderRadius: '6px', padding: '12px', width: '220px', zIndex: 50, boxShadow: '0 4px 12px rgba(0,0,0,0.5)' }}>
                          <h4 style={{ margin: '0 0 8px 0', fontSize: '12px' }}>AI Instrumental Generator</h4>
                          
                          <select value={musicMood} onChange={e => setMusicMood(e.target.value)} style={{ width: '100%', marginBottom: '8px', padding: '4px', background: 'var(--color-bg-input)', color: '#fff', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
                            {['Ambient', 'Lo-fi', 'Upbeat', 'Cinematic', 'Focus'].map(m => <option key={m} value={m}>{m}</option>)}
                          </select>
                          
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px', fontSize: '11px' }}>
                            <span>Tempo ({musicTempo} BPM)</span>
                            <input type="range" min="60" max="180" value={musicTempo} onChange={e => setMusicTempo(parseInt(e.target.value))} style={{ width: '80px' }} />
                          </div>
                          
                          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', marginBottom: '12px' }}>
                            <input type="checkbox" checked={autoMatchDuration} onChange={e => setAutoMatchDuration(e.target.checked)} />
                            Auto-match video duration
                          </label>
                          
                          <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                            <button onClick={() => setShowMusicGenerator(false)} style={{ background: 'transparent', border: '1px solid var(--color-border)', color: '#fff', padding: '4px 8px', borderRadius: '4px', fontSize: '11px', cursor: 'pointer' }}>Cancel</button>
                            <button onClick={handleGenerateMusic} style={{ background: 'var(--color-accent)', border: 'none', color: '#fff', padding: '4px 8px', borderRadius: '4px', fontSize: '11px', cursor: 'pointer' }}>Generate</button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-secondary)' }}>
              Select a recording from the sidebar to begin editing.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
