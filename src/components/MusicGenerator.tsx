// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useState } from 'react';
// @ts-expect-error -- music service types are supplied by the optional sidecar bundle.
import { MusicService, MusicGenerationProgress } from '../services/musicService';
import { useTranslation } from '../i18n';

export const MusicGenerator: React.FC = () => {
  const { t } = useTranslation();
  const [prompt, setPrompt] = useState('');
  const [progress, setProgress] = useState<MusicGenerationProgress | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleGenerate = async () => {
    setLoading(true);
    setProgress(null);
    setAudioUrl(null);

    try {
      await MusicService.generateLocalMusic(prompt, 15, (evt: any) => {
        setProgress(evt);
        if (evt.type === 'completed') {
          setAudioUrl(evt.output_path || null);
          setLoading(false);
        }
      });
    } catch (err) {
      console.error(err);
      setLoading(false);
    }
  };

  return (
    <div className="p-4 border rounded shadow-md">
      <textarea 
        className="w-full p-2 border" 
        value={prompt} 
        onChange={(e) => setPrompt(e.target.value)}
        placeholder={t('musicGen.placeholder', 'Describe the music...')}
      />
      <button 
        onClick={handleGenerate} 
        disabled={loading}
        className="mt-2 bg-blue-500 text-white p-2 rounded"
      >
        {loading ? t('musicGen.generating', 'Generating...') : t('musicGen.generateTrack', 'Generate Track')}
      </button>

      {progress && (
        <div className="mt-4">
          <p>{progress.message}</p>
          <div className="w-full bg-gray-200 h-2">
            <div 
              className="bg-green-500 h-2" 
              style={{ width: `${progress.progress * 100}%` }} 
            />
          </div>
        </div>
      )}

      {audioUrl && (
        <audio controls src={audioUrl} className="mt-4" data-testid="music-preview-player" />
      )}
    </div>
  );
};
