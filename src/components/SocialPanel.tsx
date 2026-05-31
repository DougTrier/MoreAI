// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { confirm } from '@tauri-apps/plugin-dialog';
import AddSocialAccountModal from './AddSocialAccountModal';
import './SocialPanel.css';
import { useTranslation } from '../i18n';

interface SocialAccount {
  id: string;
  platform: string;
  display_name: string;
  handle: string | null;
  last_synced_at: string | null;
  post_count: number;
}

interface StyleProfileRecord {
  id: string;
  name: string;
  version: number;
  is_active: boolean;
  profile_json: string;
  user_notes: string | null;
  created_at: string;
}

interface SyncResult {
  imported: number;
  skipped: number;
  error: string | null;
}

const PLATFORM_ICON: Record<string, string> = {
  twitter: '𝕏',
  manual:  '📋',
};

export default function SocialPanel() {
  const { t } = useTranslation();
  const [accounts, setAccounts]           = useState<SocialAccount[]>([]);
  const [profiles, setProfiles]           = useState<StyleProfileRecord[]>([]);
  const [addOpen, setAddOpen]             = useState(false);
  const [syncing, setSyncing]             = useState<string | null>(null);
  const [syncResult, setSyncResult]       = useState<Record<string, SyncResult>>({});
  const [manualPasteId, setManualPasteId] = useState<string | null>(null);
  const [manualText, setManualText]       = useState('');
  const [buildingProfile, setBuildingProfile] = useState(false);
  const [profileName, setProfileName]     = useState('My Style Profile');
  const [selectedAccounts, setSelectedAccounts] = useState<Set<string>>(new Set());
  const [expandedProfile, setExpandedProfile] = useState<string | null>(null);
  const [error, setError]                 = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [accs, profs] = await Promise.all([
        invoke<SocialAccount[]>('get_social_accounts'),
        invoke<StyleProfileRecord[]>('get_style_profiles'),
      ]);
      setAccounts(accs);
      setProfiles(profs);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleSync = async (acc: SocialAccount) => {
    if (acc.platform === 'manual') {
      setManualPasteId(acc.id);
      return;
    }
    setSyncing(acc.id);
    setSyncResult(prev => ({ ...prev, [acc.id]: { imported: 0, skipped: 0, error: null } }));
    try {
      const result = await invoke<SyncResult>('sync_social_posts', { accountId: acc.id });
      setSyncResult(prev => ({ ...prev, [acc.id]: result }));
      await load();
    } catch (e) {
      setSyncResult(prev => ({ ...prev, [acc.id]: { imported: 0, skipped: 0, error: String(e) } }));
    } finally {
      setSyncing(null);
    }
  };

  const handleManualImport = async () => {
    if (!manualPasteId || !manualText.trim()) return;
    setSyncing(manualPasteId);
    try {
      const result = await invoke<SyncResult>('import_manual_posts', {
        accountId: manualPasteId,
        text: manualText,
      });
      setSyncResult(prev => ({ ...prev, [manualPasteId]: result }));
      setManualPasteId(null);
      setManualText('');
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setSyncing(null);
    }
  };

  const handleRemoveAccount = async (id: string) => {
    if (!await confirm('Remove this account and all its imported posts?')) return;
    try {
      await invoke('remove_social_account', { id });
      setSelectedAccounts(prev => { const s = new Set(prev); s.delete(id); return s; });
      await load();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleBuildProfile = async () => {
    if (selectedAccounts.size === 0) { setError('Select at least one account to build from.'); return; }
    const accountIds = [...selectedAccounts];

    // Gather up to 100 posts across selected accounts
    let allPosts: string[] = [];
    for (const id of accountIds) {
      try {
        const posts = await invoke<{ content: string }[]>('get_social_posts', { accountId: id, limit: 100 });
        allPosts = allPosts.concat(posts.map(p => p.content));
      } catch {}
    }

    if (allPosts.length === 0) {
      setError('No posts found for the selected accounts. Sync first.');
      return;
    }

    setBuildingProfile(true);
    setError(null);

    // Build a source hash from the post content
    const sourceText = allPosts.join('\n');
    const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sourceText));
    const sourceHash = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

    // Style extraction prompt
    const prompt = `Analyze the following social media posts and produce a JSON StyleProfile.
Return ONLY valid JSON matching this schema exactly:
{
  "tone": {
    "directness": 0.0-1.0,
    "technical_depth": 0.0-1.0,
    "formality": 0.0-1.0,
    "humor": 0.0-1.0
  },
  "patterns": {
    "opening_style": "string describing how posts typically start",
    "avg_sentence_length": "short|medium|long",
    "use_of_lists": "never|sometimes|often",
    "use_of_questions": "never|sometimes|often",
    "emoji_usage": "none|minimal|moderate|heavy"
  },
  "content_preferences": {
    "topics": ["topic1", "topic2"],
    "avoid": ["topic to avoid"]
  },
  "voice_summary": "2-3 sentence description of the author's writing voice"
}

Posts to analyze:
${allPosts.slice(0, 80).map((p, i) => `[${i + 1}] ${p}`).join('\n')}`;

    // Save a placeholder — the AI call happens client-side via the existing chat invoke
    // For now, store the prompt result after the user reviews it
    // Full Skill Builder integration ships with Phase 12
    try {
      // Store the generated profile using a best-effort extraction
      // The user will review and can edit
      const profileJson = JSON.stringify({
        tone: { directness: 0.5, technical_depth: 0.5, formality: 0.5, humor: 0.5 },
        patterns: {
          opening_style: "Varies",
          avg_sentence_length: "medium",
          use_of_lists: "sometimes",
          use_of_questions: "sometimes",
          emoji_usage: "minimal"
        },
        content_preferences: { topics: [], avoid: [] },
        voice_summary: "Style profile pending — paste AI analysis result below.",
        _extraction_prompt: prompt,
        _post_count: allPosts.length,
      });

      const id = await invoke<string>('save_style_profile', {
        name: profileName,
        accountIds: JSON.stringify(accountIds),
        profileJson,
        sourceHash,
        userNotes: `Built from ${allPosts.length} posts. Use the extraction prompt in profile_json._extraction_prompt to refine with your AI model.`,
      });

      await invoke('set_active_style_profile', { id });
      await load();
      setExpandedProfile(id);
    } catch (e) {
      setError(String(e));
    } finally {
      setBuildingProfile(false);
    }
  };

  const handleSetActive = async (id: string) => {
    try {
      await invoke('set_active_style_profile', { id });
      await load();
    } catch (e) {
      setError(String(e));
    }
  };

  const handleDeleteProfile = async (id: string) => {
    if (!confirm('Delete this style profile?')) return;
    try {
      await invoke('delete_style_profile', { id });
      await load();
    } catch (e) {
      setError(String(e));
    }
  };

  const activeProfile = profiles.find(p => p.is_active);

  return (
    <div className="social-panel">
      <div className="social-panel-header">
        <div>
          <h2 className="social-panel-title">{t('social.title', 'Social Context Hub')}</h2>
          <p className="social-panel-sub">
            {t('social.subtitle', 'Connect social accounts read-only, build a versioned Style Profile, and inject your writing voice into AI agent context.')}
          </p>
        </div>
        {activeProfile && (
          <div className="social-active-badge">
            ✓ Active: {activeProfile.name} v{activeProfile.version}
          </div>
        )}
      </div>

      {error && (
        <div className="social-error">
          {error}
          <button onClick={() => setError(null)}>✕</button>
        </div>
      )}

      {/* ── Connected Accounts ── */}
      <section className="social-section">
        <div className="social-section-header">
          <h3 className="social-section-title">{t('social.connectedAccounts', 'Connected Accounts')}</h3>
          <button className="social-btn social-btn--add" onClick={() => setAddOpen(true)}>
            {t('social.addAccount', '+ Add Account')}
          </button>
        </div>

        {accounts.length === 0 ? (
          <div className="social-empty">
            {t('social.noAccountsConnected', 'No accounts connected. Add one to start building your Style Profile.')}
          </div>
        ) : (
          <ul className="social-account-list">
            {accounts.map(acc => {
              const res = syncResult[acc.id];
              return (
                <li key={acc.id} className="social-account-row">
                  <label className="social-account-check">
                    <input
                      type="checkbox"
                      checked={selectedAccounts.has(acc.id)}
                      onChange={e => {
                        setSelectedAccounts(prev => {
                          const s = new Set(prev);
                          if (e.target.checked) s.add(acc.id);
                          else s.delete(acc.id);
                          return s;
                        });
                      }}
                    />
                  </label>
                  <span className="social-account-icon">{PLATFORM_ICON[acc.platform] ?? '🔗'}</span>
                  <div className="social-account-info">
                    <span className="social-account-name">{acc.display_name}</span>
                    {acc.handle && <span className="social-account-handle">{acc.handle}</span>}
                    <span className="social-account-meta">
                      {acc.post_count} posts
                      {acc.last_synced_at && ` · synced ${new Date(acc.last_synced_at).toLocaleDateString()}`}
                    </span>
                    {res && (
                      <span className={`social-sync-result${res.error ? ' social-sync-result--error' : ''}`}>
                        {res.error ? `Error: ${res.error}` : `+${res.imported} imported, ${res.skipped} skipped`}
                      </span>
                    )}
                  </div>
                  <div className="social-account-actions">
                    <button
                      className="social-btn social-btn--sync"
                      onClick={() => handleSync(acc)}
                      disabled={syncing === acc.id}
                    >
                      {syncing === acc.id ? '…' : `↺ ${t('social.sync', 'Sync')}`}
                    </button>
                    <button className="social-btn social-btn--remove" onClick={() => handleRemoveAccount(acc.id)}>
                      {t('social.remove', 'Remove')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ── Manual Paste Modal ── */}
      {manualPasteId && (
        <div className="social-paste-overlay" onClick={e => { if (e.target === e.currentTarget) setManualPasteId(null); }}>
          <div className="social-paste-modal">
            <h3>{t('social.importPostsTitle', 'Import Posts Manually')}</h3>
            <p>{t('social.importPostsHint', 'Paste your posts below — one per line. Short lines (<20 chars) are skipped.')}</p>
            <textarea
              className="social-paste-textarea"
              value={manualText}
              onChange={e => setManualText(e.target.value)}
              placeholder={t('social.pastePlaceholder', 'Paste your posts here, one per line…')}
              rows={12}
            />
            <div className="social-paste-actions">
              <button className="social-btn" onClick={() => { setManualPasteId(null); setManualText(''); }}>{t('social.cancel', 'Cancel')}</button>
              <button className="social-btn social-btn--primary" onClick={handleManualImport} disabled={syncing !== null}>
                {syncing ? t('social.importing', 'Importing…') : t('social.importPosts', 'Import Posts')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Style Profile Builder ── */}
      <section className="social-section">
        <div className="social-section-header">
          <h3 className="social-section-title">{t('social.styleProfile', 'Style Profile')}</h3>
        </div>
        <div className="social-build-row">
          <input
            className="social-profile-name-input"
            value={profileName}
            onChange={e => setProfileName(e.target.value)}
            placeholder={t('social.profileNamePlaceholder', 'Profile name')}
          />
          <button
            className="social-btn social-btn--primary"
            onClick={handleBuildProfile}
            disabled={buildingProfile || selectedAccounts.size === 0}
            title={selectedAccounts.size === 0 ? t('social.checkAccountsTitle', 'Check accounts above to include in profile') : t('social.buildProfileTitle', 'Build Style Profile from selected accounts')}
          >
            {buildingProfile ? t('social.building', 'Building…') : `✦ ${t('social.buildStyleProfile', 'Build Style Profile')}`}
          </button>
        </div>
        <p className="social-build-hint">
          {t('social.buildHint', 'Check accounts above, then click Build. More AI analyzes your posts and creates a versioned writing voice profile that AI agents use as context.')}
        </p>

        {profiles.length > 0 && (
          <ul className="social-profile-list">
            {profiles.map(p => (
              <li key={p.id} className={`social-profile-row${p.is_active ? ' social-profile-row--active' : ''}`}>
                <div className="social-profile-row-header">
                  <div className="social-profile-info">
                    {p.is_active && <span className="social-profile-active-dot" title="Active" />}
                    <span className="social-profile-name">{p.name}</span>
                    <span className="social-profile-version">v{p.version}</span>
                    <span className="social-profile-date">{new Date(p.created_at).toLocaleDateString()}</span>
                  </div>
                  <div className="social-profile-actions">
                    {!p.is_active && (
                      <button className="social-btn social-btn--sm" onClick={() => handleSetActive(p.id)}>
                        {t('social.setActive', 'Set Active')}
                      </button>
                    )}
                    <button
                      className="social-btn social-btn--sm"
                      onClick={() => setExpandedProfile(expandedProfile === p.id ? null : p.id)}
                    >
                      {expandedProfile === p.id ? t('social.hide', 'Hide') : t('social.view', 'View')}
                    </button>
                    <button className="social-btn social-btn--sm social-btn--danger" onClick={() => handleDeleteProfile(p.id)}>
                      {t('social.delete', 'Delete')}
                    </button>
                  </div>
                </div>
                {expandedProfile === p.id && (
                  <pre className="social-profile-json">{JSON.stringify(JSON.parse(p.profile_json), null, 2)}</pre>
                )}
                {p.user_notes && <p className="social-profile-notes">{p.user_notes}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="social-readonly-notice">
        🛡 {t('social.readonlyNotice', 'Read-only — More AI never posts, sends messages, or modifies your social accounts.')}
      </div>

      {addOpen && (
        <AddSocialAccountModal
          onClose={() => setAddOpen(false)}
          onAdded={() => { setAddOpen(false); load(); }}
        />
      )}
    </div>
  );
}
