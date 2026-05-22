// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * AboutModal.tsx — About More AI by Trier OS
 * ============================================
 * Modal dialog displaying application identity, creator bio,
 * and support/donation links. Opened via the About button in
 * the app header. Closes on backdrop click, Escape key, or
 * the close button.
 *
 * -- PROPS --
 *   isOpen   — controls modal visibility
 *   onClose  — callback to close the modal
 */

import { useEffect } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import logo from '../assets/logo.png';
import { useTranslation } from '../i18n';
import './AboutModal.css';

interface AboutModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function AboutModal({ isOpen, onClose }: AboutModalProps) {
  const { t } = useTranslation();
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="about-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('about.title', 'About More AI by Trier OS')}
    >
      <div className="about-modal" onClick={(e) => e.stopPropagation()}>

        <button className="about-close" onClick={onClose} aria-label={t('about.close', 'Close')}>✕</button>

        <div className="about-logo-wrap">
          <img src={logo} alt={t('about.title', 'More AI by Trier OS')} className="about-logo" />
        </div>

        <h1 className="about-title">{t('about.title', 'More AI by Trier OS')}</h1>

        <div className="about-version-badge">v1.0.7</div>

        <p className="about-tagline">
          {t('about.tagline', 'The governed AI execution platform for creators, builders, and enterprises.')}
        </p>

        <div className="about-stats-row">
          <div className="about-stat">
            <span className="about-stat-value">28</span>
            <span className="about-stat-label">{t('about.stat.workspaces', 'Workspaces')}</span>
          </div>
          <div className="about-stat-sep" />
          <div className="about-stat">
            <span className="about-stat-value">11</span>
            <span className="about-stat-label">{t('about.stat.languages', 'Languages')}</span>
          </div>
          <div className="about-stat-sep" />
          <div className="about-stat">
            <span className="about-stat-value">{t('about.stat.localFirstValue', 'Local-first')}</span>
            <span className="about-stat-label">{t('about.stat.localFirstLabel', 'No cloud required')}</span>
          </div>
        </div>

        <div className="about-features">
          <span className="about-feature-pill">{t('about.feature.multiModel', 'Multi-model streaming')}</span>
          <span className="about-feature-pill">{t('about.feature.governed', 'Governed execution')}</span>
          <span className="about-feature-pill">{t('about.feature.localMedia', 'Local music & voice')}</span>
          <span className="about-feature-pill">{t('about.feature.auditChain', 'Cryptographic audit chain')}</span>
          <span className="about-feature-pill">{t('about.feature.swarm', 'Swarm & Orchestra modes')}</span>
          <span className="about-feature-pill">{t('about.feature.bridge', 'P2P Bridge Agent')}</span>
        </div>

        <div className="about-divider" />

        <div className="about-creator-block">
          <span className="about-label">{t('about.creatorLabel', 'Creator')}</span>
          <span className="about-creator-name">{t('about.builtBy', 'Doug Trier / Trier OS')}</span>
          <span className="about-creator-sub">{t('about.copyright', 'Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.')}</span>
        </div>

        <div className="about-divider" />

        <div className="about-support-block">
          <span className="about-label">{t('about.donate', 'Support Development')}</span>
          <p className="about-support-desc">
            {t('about.supportDesc', 'More AI is a solo-built, fully open-source platform — free forever, no paywalls, no subscriptions. Keeping infrastructure of this scale actively developed carries real monthly costs. If this platform is delivering value to your work, your support makes a direct difference.')}
          </p>
          <div className="about-link-row">
            <button
              id="about-link-github-sponsors"
              className="about-link about-link--github"
              onClick={() => openUrl("https://github.com/sponsors/DougTrier")}
            >
              <svg className="about-link-icon" viewBox="0 0 24 24" fill="currentColor" width="18" height="18" aria-hidden="true">
                <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.1 3.3 9.42 7.88 10.95.58.1.79-.25.79-.56v-2.02c-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11.1 11.1 0 012.89-.39c.98 0 1.97.13 2.89.39 2.2-1.49 3.16-1.18 3.16-1.18.63 1.58.24 2.75.12 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.38-5.25 5.67.41.36.78 1.06.78 2.13v3.16c0 .31.21.67.8.56A10.51 10.51 0 0023.5 12C23.5 5.65 18.35.5 12 .5z"/>
              </svg>
              {t('about.github', 'GitHub Sponsors')}
            </button>

            <button
              id="about-link-coffee"
              className="about-link about-link--coffee"
              onClick={() => openUrl("https://buymeacoffee.com/dougtrier")}
            >
              <span className="about-link-icon" aria-hidden="true">☕</span>
              {t('about.coffee', 'Buy Me a Coffee')}
            </button>
          </div>
        </div>

        <div className="about-divider" />

        <p className="about-copyright">{t('about.techStack', 'MIT License · Built with Tauri + Rust + React')}</p>

      </div>
    </div>
  );
}

