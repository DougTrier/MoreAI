// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useTranslation } from '../i18n';

interface Props {
  isOpen: boolean;
  onSelect: (tab: string, template: string) => void;
  onDismiss: () => void;
}

export default function IntelligentOnboardingModal({ isOpen, onSelect, onDismiss }: Props) {
  const { t } = useTranslation();
  if (!isOpen) return null;

  const recipes = [
    { id: 'app', title: t('onboard.recipe.app.title', 'Build a Web App'), desc: t('onboard.recipe.app.desc', 'AI-assisted coding with hot-reload'), tab: 'ide', icon: '💻' },
    { id: 'song', title: t('onboard.recipe.song.title', 'Make a Song'), desc: t('onboard.recipe.song.desc', 'Generate stems and mix tracks'), tab: 'music', icon: '🎵' },
    { id: 'research', title: t('onboard.recipe.research.title', 'Automate Research'), desc: t('onboard.recipe.research.desc', 'Deep dive into local documents'), tab: 'knowledge', icon: '📚' },
    { id: 'video', title: t('onboard.recipe.video.title', 'Create a YouTube Short'), desc: t('onboard.recipe.video.desc', 'Avatars, TTS, and auto-captions'), tab: 'avatar', icon: '🎥' },
    { id: 'game', title: t('onboard.recipe.game.title', 'Design a Game Prop'), desc: t('onboard.recipe.game.desc', '3D modeling from text/images'), tab: 'threed', icon: '🎲' },
    { id: 'pipeline', title: t('onboard.recipe.pipeline.title', 'Automate Work'), desc: t('onboard.recipe.pipeline.desc', 'Build a visual node pipeline'), tab: 'workflow', icon: '⚙️' },
  ];

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 99999 }}>
      <div style={{ background: '#11131a', padding: 32, borderRadius: 12, border: '1px solid #3d4263', width: 600, maxWidth: '90%' }}>
        <h2 style={{ margin: '0 0 8px 0', fontSize: 24 }}>{t('onboard.title', 'Welcome to Trier OS')}</h2>
        <p style={{ opacity: 0.7, marginBottom: 24, fontSize: 14 }}>{t('onboard.subtitle', "What would you like to build today? Choose a guided recipe to get started with a pre-configured template.")}</p>
        
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          {recipes.map(r => (
            <button
              key={r.id}
              onClick={() => onSelect(r.tab, r.id)}
              style={{
                background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff',
                padding: 16, borderRadius: 8, textAlign: 'left', cursor: 'pointer', transition: 'all 0.2s',
                display: 'flex', flexDirection: 'column', gap: 8
              }}
              onMouseOver={e => e.currentTarget.style.background = 'rgba(255,255,255,0.1)'}
              onMouseOut={e => e.currentTarget.style.background = 'rgba(255,255,255,0.05)'}
            >
              <div style={{ fontSize: 24 }}>{r.icon}</div>
              <div style={{ fontWeight: 'bold', fontSize: 14 }}>{r.title}</div>
              <div style={{ fontSize: 12, opacity: 0.6 }}>{r.desc}</div>
            </button>
          ))}
        </div>

        <div style={{ marginTop: 24, textAlign: 'center' }}>
          <button onClick={onDismiss} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.5)', cursor: 'pointer', fontSize: 12, textDecoration: 'underline' }}>
            {t('onboard.skip', "Skip for now, I know what I'm doing")}
          </button>
        </div>
      </div>
    </div>
  );
}
