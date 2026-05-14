// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { convertFileSrc } from '@tauri-apps/api/core';
import type { ModelRecord } from '../types/models';
import './VideoResponsePanel.css';
import { useTranslation } from '../i18n';

interface Props {
  model: ModelRecord;
  sessionId: string;
  prompt: string;
}

export default function VideoResponsePanel({ model, sessionId, prompt }: Props) {
  const { t } = useTranslation();
  const [status, setStatus]   = useState('Starting video engine…');
  const [step, setStep]       = useState(0);
  const [total, setTotal]     = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [videoPath, setVideoPath] = useState<string | null>(null);
  const [error, setError]     = useState<string | null>(null);
  const [done, setDone]       = useState(false);

  useEffect(() => {
    const progressKey = `video:progress:${sessionId}:${model.id}`;
    const doneKey     = `video:done:${sessionId}:${model.id}`;
    const errorKey    = `video:error:${sessionId}:${model.id}`;

    const unsubProgress = listen<Record<string, unknown>>(progressKey, e => {
      const p = e.payload;
      if (typeof p.status === 'string') {
        setStatus(p.status);
      } else if (p.type === 'progress') {
        const s = (p.step as number) ?? 0;
        const t = (p.total as number) ?? 0;
        const el = (p.elapsed_s as number) ?? 0;
        setStep(s);
        setTotal(t);
        setElapsed(el);
        if (t > 0) setStatus(`Step ${s} / ${t}  (${el}s)`);
      }
    });

    const unsubDone = listen<{ video_path: string; elapsed_s: number }>(doneKey, e => {
      setVideoPath(e.payload.video_path);
      setElapsed(e.payload.elapsed_s);
      setStatus(`Done in ${e.payload.elapsed_s}s`);
      setDone(true);
    });

    const unsubError = listen<{ error: string }>(errorKey, e => {
      setError(e.payload.error);
      setDone(true);
    });

    return () => {
      unsubProgress.then(f => f());
      unsubDone.then(f => f());
      unsubError.then(f => f());
    };
  }, [sessionId, model.id]);

  const pct = total > 0 ? Math.round((step / total) * 100) : 0;

  if (error) {
    return (
      <div className="vrp-panel vrp-panel--error">
        <div className="vrp-error-icon">✕</div>
        <div className="vrp-error-text">{error}</div>
      </div>
    );
  }

  if (done && videoPath) {
    const src = convertFileSrc(videoPath);
    return (
      <div className="vrp-panel vrp-panel--done">
        <div className="vrp-done-header">
          <span className="vrp-done-label">{t('vidrsp.generated_in', 'Generated in')} {elapsed}s</span>
          <a className="vrp-download-btn" href={src} download>
            {t('vidrsp.download', '↓ Download')}
          </a>
        </div>
        <video
          className="vrp-video"
          controls
          autoPlay
          loop
          playsInline
          src={src}
        />
        <div className="vrp-prompt-caption">{prompt}</div>
      </div>
    );
  }

  return (
    <div className="vrp-panel vrp-panel--generating">
      <div className="vrp-status">{status}</div>
      {total > 0 && (
        <div className="vrp-progress-wrap">
          <div className="vrp-progress-bar" style={{ width: `${pct}%` }} />
          <span className="vrp-progress-pct">{pct}%</span>
        </div>
      )}
      {total === 0 && <div className="vrp-spinner" />}
    </div>
  );
}

