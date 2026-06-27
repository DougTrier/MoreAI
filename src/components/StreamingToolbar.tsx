// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import { save as saveDialog } from '@tauri-apps/plugin-dialog';
import { useTranslation } from '../i18n';

type RecordingQuality = 'standard' | 'high' | 'archive';

const RECORDING_QUALITY_OPTIONS: Array<{ id: RecordingQuality; label: string }> = [
  { id: 'standard', label: 'Std' },
  { id: 'high', label: 'High' },
  { id: 'archive', label: 'Archive' },
];

export const StreamingToolbar: React.FC = () => {
  const { t } = useTranslation();
  const [streamStatus, setStreamStatus] = useState<'offline' | 'live'>('offline');
  const [platform, setPlatform] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  
  const [pickerOpen, setPickerOpen] = useState(false);
  const [availablePlatforms, setAvailablePlatforms] = useState<string[]>([]);
  const [selectedPlatform, setSelectedPlatform] = useState<string>('');

  const [recordingStatus, setRecordingStatus] = useState<'offline' | 'recording'>('offline');
  const [recordDuration, setRecordDuration] = useState(0);
  const [lastRecordingPath, setLastRecordingPath] = useState<string | null>(null);
  const [recordingQuality, setRecordingQuality] = useState<RecordingQuality>('high');
  
  useEffect(() => {
    // Initial status
    invoke<any>('get_stream_status').then(res => {
      if (res.active) {
        setStreamStatus('live');
        setPlatform(res.platform);
        setMicMuted(res.mic_muted);
      }
    }).catch(() => {});

    invoke<any>('get_recording_status').then(res => {
      if (res.active) {
        setRecordingStatus('recording');
        setRecordDuration(res.duration_s);
      }
    }).catch(() => {});

    // Listeners
    const unlistenStatus = listen<any>('stream:status_changed', (e) => {
      setStreamStatus(e.payload.status);
      if (e.payload.status === 'live') {
        setPlatform(e.payload.platform);
        setDuration(0);
      } else {
        setPlatform(null);
      }
    });
    
    const unlistenMic = listen<any>('stream:mic_state_changed', (e) => {
      setMicMuted(e.payload.muted);
    });

    const unlistenRecStart = listen<any>('recording:started', () => {
      setRecordingStatus('recording');
      setRecordDuration(0);
    });

    const unlistenRecStop = listen<any>('recording:stopped', (e) => {
      setRecordingStatus('offline');
      const fp: string = e.payload?.file_path ?? '';
      if (fp) setLastRecordingPath(fp);
    });

    const unlistenRecError = listen<any>('recording:error', () => {
      // Sink writer failed to initialise — reset UI so user can try again.
      setRecordingStatus('offline');
      setRecordDuration(0);
    });

    return () => {
      unlistenStatus.then(f => f());
      unlistenMic.then(f => f());
      unlistenRecStart.then(f => f());
      unlistenRecStop.then(f => f());
      unlistenRecError.then(f => f());
    };
  }, []);

  useEffect(() => {
    if (streamStatus === 'live') {
      const timer = setInterval(() => setDuration(d => d + 1), 1000);
      return () => clearInterval(timer);
    }
  }, [streamStatus]);

  useEffect(() => {
    if (recordingStatus === 'recording') {
      const timer = setInterval(() => setRecordDuration(d => d + 1), 1000);
      return () => clearInterval(timer);
    }
  }, [recordingStatus]);

  const loadPlatforms = async () => {
    try {
      const plats = await invoke<string[]>('get_configured_platforms');
      setAvailablePlatforms(plats);
      if (plats.length > 0 && !selectedPlatform) {
        setSelectedPlatform(plats[0]);
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleOpenPicker = async () => {
    await loadPlatforms();
    setPickerOpen(true);
  };

  const handleGoLive = async () => {
    if (!selectedPlatform) return;
    try {
      await invoke('start_stream', { platform: selectedPlatform });
      setPickerOpen(false);
    } catch (e: any) {
      // stream:platform_error event also fires with a friendly message — this alert is a fallback
      console.error('[Stream] start_stream failed:', e);
      setPickerOpen(false);
    }
  };

  const handleStopStream = async () => {
    try {
      await invoke('stop_stream');
    } catch (e) {
      console.error(e);
    }
  };

  const toggleMic = async () => {
    try {
      if (micMuted) {
        await invoke('unmute_stream_mic');
      } else {
        await invoke('mute_stream_mic');
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleStartRecording = async () => {
    const now = new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
    const savePath = await saveDialog({
      filters: [{ name: 'Screen Recording (MP4)', extensions: ['mp4'] }],
      defaultPath: `More_AI_Session_${now}.mp4`,
    });
    if (!savePath) return;
    try {
      await invoke('start_recording', { savePath, quality: recordingQuality });
    } catch (e: any) {
      console.error('[Recording] start_recording failed:', e);
    }
  };

  const formatDuration = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <>
      {streamStatus === 'live' ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(239, 68, 68, 0.1)', padding: '2px 8px', borderRadius: '4px', border: '1px solid rgba(239, 68, 68, 0.3)' }}>
          <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#ef4444', animation: 'pulse 2s infinite' }} />
          <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#ef4444' }}>LIVE</span>
          <span style={{ fontSize: '12px', color: 'var(--color-text-secondary)' }}>{formatDuration(duration)}</span>
          <span style={{ fontSize: '11px', color: 'var(--color-text-dim)' }}>({platform})</span>
          <button
            onClick={toggleMic}
            style={{ marginLeft: 4, background: 'transparent', border: 'none', cursor: 'pointer', padding: 2, color: micMuted ? '#ef4444' : 'var(--color-text-primary)' }}
            title={micMuted ? t('stream.unmuteMic', 'Unmute Mic') : t('stream.muteMic', 'Mute Mic')}
          >
            {micMuted ? '🔇' : '🎙️'}
          </button>
          <button 
            onClick={handleStopStream}
            style={{ marginLeft: 8, padding: '2px 6px', fontSize: '11px', background: '#ef4444', color: '#fff', border: 'none', borderRadius: '3px', cursor: 'pointer' }}
          >
            {t('stream.endStream', 'End Stream')}
          </button>
        </div>
      ) : (
        <button
          onClick={handleOpenPicker}
          style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'rgba(34, 197, 94, 0.1)', color: '#22c55e', border: '1px solid rgba(34, 197, 94, 0.3)', padding: '4px 10px', borderRadius: '4px', fontSize: '12px', cursor: 'pointer' }}
          title={t('stream.goLiveTitle', 'Go Live - start a live RTMP stream to YouTube, Twitch, or another configured platform')}
        >
          <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#22c55e' }} />
              {t('stream.goLive', 'Go Live')}
            </button>
      )}

      {recordingStatus === 'recording' ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(239, 68, 68, 0.1)', padding: '2px 8px', borderRadius: '4px', border: '1px solid rgba(239, 68, 68, 0.3)' }}>
          <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#ef4444' }} />
          <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#ef4444' }}>REC</span>
          <span style={{ fontSize: '12px', color: 'var(--color-text-secondary)' }}>{formatDuration(recordDuration)}</span>
          <button 
            onClick={() => invoke('stop_recording')}
            style={{ marginLeft: 8, padding: '2px 6px', fontSize: '11px', background: '#ef4444', color: '#fff', border: 'none', borderRadius: '3px', cursor: 'pointer' }}
          >
            {t('stream.stopRec', 'Stop REC')}
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <select
            value={recordingQuality}
            onChange={e => setRecordingQuality(e.target.value as RecordingQuality)}
            title="Recording quality"
            style={{
              height: 26,
              minWidth: 68,
              background: 'var(--color-bg-elevated)',
              color: 'var(--color-text-primary)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              borderRadius: 4,
              fontSize: 11,
              fontWeight: 700,
              padding: '2px 4px',
            }}
          >
            {RECORDING_QUALITY_OPTIONS.map(option => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </select>
          <button
            onClick={handleStartRecording}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'transparent', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.5)', padding: '4px 10px', borderRadius: '4px', fontSize: '12px', cursor: 'pointer' }}
            title={t('stream.recordTitle', 'Record - capture the More AI window as an MP4 with DugBee/system audio and microphone audio. Saved to your chosen location.')}
          >
            <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#ef4444' }} />
            {t('stream.record', 'Record')}
          </button>
        </div>
      )}

      {lastRecordingPath && (
        <div style={{ position: 'fixed', bottom: '48px', right: '16px', background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)', borderRadius: '6px', padding: '8px 12px', fontSize: '11px', color: 'var(--color-text-secondary)', zIndex: 1001, maxWidth: '300px', wordBreak: 'break-all' }}>
          {t('stream.recordingSaved', 'Recording saved:')} {lastRecordingPath.split(/[\\/]/).pop()}
          <button onClick={() => setLastRecordingPath(null)} style={{ marginLeft: 8, background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-text-dim)', fontSize: '11px' }}>×</button>
        </div>
      )}

      {pickerOpen && (
        <div style={{ position: 'absolute', top: '50px', right: '100px', background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)', borderRadius: '6px', padding: '16px', zIndex: 1000, boxShadow: '0 4px 12px rgba(0,0,0,0.2)', width: '250px' }}>
          <h4 style={{ margin: '0 0 12px 0', fontSize: '14px' }}>{t('stream.startStream', 'Start Stream')}</h4>
          
          {availablePlatforms.length === 0 ? (
            <p style={{ fontSize: '12px', color: 'var(--color-text-secondary)', marginBottom: '12px' }}>
              {t('stream.noPlatforms', 'No platforms configured. Go to Settings > P2P to add a stream key.')}
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
              {availablePlatforms.map(p => (
                <label key={p} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' }}>
                  <input 
                    type="radio" 
                    name="platform" 
                    checked={selectedPlatform === p} 
                    onChange={() => setSelectedPlatform(p)} 
                  />
                  {p}
                </label>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button 
              onClick={() => setPickerOpen(false)}
              style={{ padding: '4px 8px', fontSize: '12px', background: 'transparent', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', borderRadius: '4px', cursor: 'pointer' }}
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button 
              onClick={handleGoLive}
              disabled={!selectedPlatform || availablePlatforms.length === 0}
              style={{ padding: '4px 8px', fontSize: '12px', background: '#22c55e', border: 'none', color: '#fff', borderRadius: '4px', cursor: availablePlatforms.length === 0 ? 'not-allowed' : 'pointer', opacity: availablePlatforms.length === 0 ? 0.5 : 1 }}
            >
              {t('stream.goLive', 'Go Live')}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
