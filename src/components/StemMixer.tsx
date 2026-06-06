// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useRef, useEffect } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './StemMixer.css';

interface Stems {
  vocals: string;
  drums: string;
  bass: string;
  other: string;
}

interface Props {
  stems: Stems;
  onClose?: () => void;
}

type TrackId = keyof Stems;
const TRACKS: { id: TrackId; label: string; color: string }[] = [
  { id: 'vocals', label: 'Vocals', color: '#ec4899' },
  { id: 'drums',  label: 'Drums',  color: '#eab308' },
  { id: 'bass',   label: 'Bass',   color: '#3b82f6' },
  { id: 'other',  label: 'Other',  color: '#10b981' },
];

export default function StemMixer({ stems, onClose }: Props) {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);

  const [volumes, setVolumes] = useState<Record<TrackId, number>>({ vocals: 1, drums: 1, bass: 1, other: 1 });
  const [mutes, setMutes] = useState<Record<TrackId, boolean>>({ vocals: false, drums: false, bass: false, other: false });
  const [solos, setSolos] = useState<Record<TrackId, boolean>>({ vocals: false, drums: false, bass: false, other: false });

  const refs = {
    vocals: useRef<HTMLAudioElement>(null),
    drums: useRef<HTMLAudioElement>(null),
    bass: useRef<HTMLAudioElement>(null),
    other: useRef<HTMLAudioElement>(null),
  };

  const isAnySolo = Object.values(solos).some(v => v);

  // Sync mute/volume state to audio elements
  useEffect(() => {
    TRACKS.forEach(({ id }) => {
      const el = refs[id].current;
      if (!el) return;
      el.volume = volumes[id];
      el.muted = mutes[id] || (isAnySolo && !solos[id]);
    });
  }, [volumes, mutes, solos, isAnySolo]);

  const togglePlay = () => {
    if (playing) {
      TRACKS.forEach(({ id }) => refs[id].current?.pause());
      setPlaying(false);
    } else {
      // resync time
      const time = refs.vocals.current?.currentTime || 0;
      TRACKS.forEach(({ id }) => {
        if (refs[id].current) {
          refs[id].current!.currentTime = time;
          refs[id].current!.play().catch(() => {});
        }
      });
      setPlaying(true);
    }
  };

  const handleSeek = (pct: number) => {
    const time = (pct / 100) * duration;
    TRACKS.forEach(({ id }) => {
      if (refs[id].current) refs[id].current!.currentTime = time;
    });
    setProgress(pct);
  };

  return (
    <div className="sm-root">
      <div className="sm-header">
        <h3 className="sm-title">{t('stem.title', 'Stem Mixer')}</h3>
        <div className="sm-controls">
          <button className="sm-play-btn" onClick={togglePlay}>
            {playing ? t('stem.pause', '? Pause') : t('stem.play', '? Play Stems')}
          </button>
        </div>
        {onClose && <button className="sm-close-btn" onClick={onClose} aria-label={t('stem.closeAriaLabel', 'Close')}>?</button>}
      </div>

      <div className="sm-progress-row">
        <input
          type="range"
          className="sm-progress"
          min={0} max={100} value={progress}
          onChange={e => handleSeek(Number(e.target.value))}
        />
      </div>

      <div className="sm-tracks">
        {TRACKS.map(({ id, label, color }) => {
          const isMuted = mutes[id] || (isAnySolo && !solos[id]);
          return (
            <div key={id} className={`sm-track ${isMuted ? 'sm-track--muted' : ''}`}>
              <audio
                ref={refs[id]}
                src={convertFileSrc(stems[id])}
                onTimeUpdate={() => {
                  if (id === 'vocals' && refs.vocals.current) {
                    setProgress((refs.vocals.current.currentTime / duration) * 100 || 0);
                  }
                }}
                onLoadedMetadata={() => {
                  if (id === 'vocals' && refs.vocals.current) {
                    setDuration(refs.vocals.current.duration);
                  }
                }}
                onEnded={() => {
                  if (id === 'vocals') {
                    setPlaying(false);
                    setProgress(0);
                  }
                }}
              />
              <div className="sm-track-label" style={{ borderLeftColor: color }}>{label}</div>
              <div className="sm-track-actions">
                <button
                  className={`sm-btn sm-btn--mute ${mutes[id] ? 'sm-btn--active' : ''}`}
                  onClick={() => setMutes(p => ({ ...p, [id]: !p[id] }))}
                  title={t('stem.muteTitle', 'Mute')}
                >
                  M
                </button>
                <button
                  className={`sm-btn sm-btn--solo ${solos[id] ? 'sm-btn--active' : ''}`}
                  onClick={() => setSolos(p => ({ ...p, [id]: !p[id] }))}
                  title={t('stem.soloTitle', 'Solo')}
                >
                  S
                </button>
              </div>
              <input
                type="range"
                className="sm-vol-slider"
                style={{ accentColor: color }}
                min={0} max={1} step={0.01}
                value={volumes[id]}
                onChange={e => setVolumes(p => ({ ...p, [id]: Number(e.target.value) }))}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
