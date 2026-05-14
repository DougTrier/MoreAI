// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './AddSocialAccountModal.css';
import { useTranslation } from '../i18n';

interface Props {
  onClose: () => void;
  onAdded: () => void;
}

type Platform = 'twitter' | 'manual';

export default function AddSocialAccountModal({ onClose, onAdded }: Props) {
  const { t } = useTranslation();
  const [platform, setPlatform]     = useState<Platform>('twitter');
  const [displayName, setDisplayName] = useState('');
  const [handle, setHandle]         = useState('');
  const [token, setToken]           = useState('');
  const [saving, setSaving]         = useState(false);
  const [error, setError]           = useState<string | null>(null);

  const handleSave = async () => {
    if (!displayName.trim()) { setError(t('socialmod.err_display_name', 'Display name is required.')); return; }
    if (platform === 'twitter' && !token.trim()) { setError(t('socialmod.err_bearer_token', 'Bearer Token is required for Twitter.')); return; }

    setSaving(true);
    setError(null);
    try {
      await invoke('add_social_account', {
        platform,
        displayName: displayName.trim(),
        handle: handle.trim() || null,
        token: token.trim() || 'manual',
      });
      onAdded();
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="asa-overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="asa-modal">
        <div className="asa-header">
          <h3 className="asa-title">{t('socialmod.title', 'Connect Social Account')}</h3>
          <button className="asa-close" onClick={onClose}>✕</button>
        </div>

        {/* Platform selector */}
        <div className="asa-platforms">
          <button
            className={`asa-platform-btn${platform === 'twitter' ? ' asa-platform-btn--active' : ''}`}
            onClick={() => setPlatform('twitter')}
          >
            <span className="asa-platform-icon">𝕏</span>
            {t('socialmod.platform_twitter', 'Twitter / X')}
          </button>
          <button
            className={`asa-platform-btn${platform === 'manual' ? ' asa-platform-btn--active' : ''}`}
            onClick={() => setPlatform('manual')}
          >
            <span className="asa-platform-icon">📋</span>
            {t('socialmod.platform_manual', 'Manual Import')}
          </button>
        </div>

        <div className="asa-fields">
          <label className="asa-label">
            {t('socialmod.display_name', 'Display Name')}
            <input
              className="asa-input"
              placeholder={t('socialmod.display_name_placeholder', 'e.g. My Twitter')}
              value={displayName}
              onChange={e => setDisplayName(e.target.value)}
            />
          </label>

          {platform === 'twitter' && (
            <>
              <label className="asa-label">
                {t('socialmod.twitter_handle', 'Twitter Handle')}
                <input
                  className="asa-input"
                  placeholder={t('socialmod.twitter_handle_placeholder', '@yourusername')}
                  value={handle}
                  onChange={e => setHandle(e.target.value)}
                />
              </label>
              <label className="asa-label">
                {t('socialmod.bearer_token', 'Bearer Token')}
                <input
                  className="asa-input asa-input--mono"
                  type="password"
                  placeholder={t('socialmod.bearer_token_placeholder', 'Paste your Bearer Token from developer.twitter.com')}
                  value={token}
                  onChange={e => setToken(e.target.value)}
                />
                <span className="asa-hint">
                  {t('socialmod.bearer_token_hint', 'Get a Bearer Token at developer.twitter.com → Your App → Keys and Tokens. Read-only access is all that\'s needed.')}
                </span>
              </label>
            </>
          )}

          {platform === 'manual' && (
            <p className="asa-hint asa-hint--block">
              {t('socialmod.manual_hint', 'After connecting, use the Sync button to paste your posts directly. No API key needed.')}
            </p>
          )}
        </div>

        {error && <div className="asa-error">{error}</div>}

        <div className="asa-actions">
          <button className="asa-btn asa-btn--cancel" onClick={onClose}>{t('socialmod.cancel', 'Cancel')}</button>
          <button className="asa-btn asa-btn--save" onClick={handleSave} disabled={saving}>
            {saving ? t('socialmod.connecting', 'Connecting…') : t('socialmod.connect_account', 'Connect Account')}
          </button>
        </div>
      </div>
    </div>
  );
}

